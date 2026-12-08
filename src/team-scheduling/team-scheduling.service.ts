
import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';

import {
  IsNull,
  Repository,
  Between,
  In,
  DataSource,
} from 'typeorm';

import { BulkAssignTeamScheduleDto } from './dto/bulk-assign-team-schedule.dto.js';
import { UserEmployeeMapping } from './entities/user-employee-mapping.entity.js';
import { ProjectEmployeeMapping } from './entities/project-employee-mapping.entity.js';
import { ProjectEmployeeMappingType } from './enums/project-employee-mapping-type.enum.js';

import {
  Shift,
  ShiftDirection,
} from '../Shift/entities/shift.entity.js';

import { Schedule } from '../scheduling/entities/scheduling.entity.js';

import {
  EmployeeSchedule,
  ScheduleStatus,
  ScheduleSource,
} from '../schedule-viewer/entities/employee-schedule.entity.js';

import { Holiday } from '../holiday/entities/holiday.entity/holiday.entity.js';
import { PairShiftMapping } from '../schedule-viewer/entities/pair-shift-mapping.entity.js';
import { BulkSaveTeamScheduleDto } from './dto/bulk-save-team-schedule.dto.js';

// =============================================================
// TYPES
// =============================================================

interface TeamSchedulingPrincipal {
  sub: number;
  campusId: number;
  accountType?: string;
}

interface EmployeeFilters {
  search?: string;
  employeeCode?: string;
}

interface WeekFilters extends EmployeeFilters {
  days?: string;
}

export enum TeamScheduleDayType {
  WORKING = 'WORKING',
  WEEK_OFF = 'WEEK_OFF',
  HOLIDAY = 'HOLIDAY',
}

export interface ProjectEmployee {
  id: number;
  employeeName: string;
  employeeCode: string;
  mappingType: string;
}

export interface TeamEmployeeQuery {
  search?: string;
  name?: string;
  employeeCode?: string;
  limit?: string | number;
  offset?: string | number;
}

export interface TeamWeekQuery extends TeamEmployeeQuery {
  startDate?: string;
  days?: string | string[];
}

export interface WeekDay {
  date: string;
  dayName: string;
  dayType: TeamScheduleDayType;
  holidayName: string | null;
  isSchedulingBlocked: boolean;
  isWithinAdvanceLimit: boolean;
  savedScheduleId: number | null;
  loginShift: {
    id: number;
    shiftName: string;
    cabTime: string;
  } | null;
  logoutShift: {
    id: number;
    shiftName: string;
    cabTime: string;
  } | null;
  logoutDate: string | null;
}

// =============================================================
// SERVICE
// =============================================================

@Injectable()
export class TeamSchedulingService {
  constructor(
    @InjectRepository(UserEmployeeMapping)
    private readonly userEmployeeMappingRepository: Repository<UserEmployeeMapping>,

    @InjectRepository(ProjectEmployeeMapping)
    private readonly projectEmployeeMappingRepository: Repository<ProjectEmployeeMapping>,

    @InjectRepository(EmployeeSchedule)
    private readonly employeeScheduleRepository: Repository<EmployeeSchedule>,

    @InjectRepository(PairShiftMapping)
    private readonly pairShiftMappingRepository: Repository<PairShiftMapping>,

    @InjectRepository(Schedule)
    private readonly scheduleRepository: Repository<Schedule>,

    @InjectRepository(Holiday)
    private readonly holidayRepository: Repository<Holiday>,

    private readonly dataSource: DataSource,
  ) {}

  // =========================================================
  // COMMON HELPERS
  // =========================================================

  private addDays(date: string | Date, days: number): string {
    const result = new Date(
      typeof date === 'string'
        ? `${date}T00:00:00.000Z`
        : date,
    );

    result.setUTCDate(result.getUTCDate() + days);

    return result.toISOString().slice(0, 10);
  }

  private validateDate(value: string, fieldName: string): Date {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new BadRequestException(
        `${fieldName} must be in YYYY-MM-DD format`,
      );
    }

    const date = new Date(`${value}T00:00:00.000Z`);

    if (
      Number.isNaN(date.getTime()) ||
      date.toISOString().slice(0, 10) !== value
    ) {
      throw new BadRequestException(`Invalid ${fieldName}`);
    }

    return date;
  }

  private validateMonday(value: string, fieldName: string): Date {
    const date = this.validateDate(value, fieldName);

    if (date.getUTCDay() !== 1) {
      throw new BadRequestException(
        `${fieldName} must be a Monday`,
      );
    }

    return date;
  }

  private getIndiaDate(): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  }

  private getMaxAdvanceDate(
    today: string,
    maxAdvanceDays: number,
  ): string {
    return this.addDays(today, maxAdvanceDays);
  }

  private getWorkingDaySettings(
    schedule: Schedule,
  ): Record<number, boolean> {
    return {
      0: schedule.worksSun,
      1: schedule.worksMon,
      2: schedule.worksTue,
      3: schedule.worksWed,
      4: schedule.worksThu,
      5: schedule.worksFri,
      6: schedule.worksSat,
    };
  }

  private getWeekdayNames(): string[] {
    return [
      'Sunday',
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
    ];
  }

  private getWeekdayNumbers(days?: string): number[] {
    const weekdayMap: Record<string, number> = {
      SUN: 0,
      MON: 1,
      TUE: 2,
      WED: 3,
      THU: 4,
      FRI: 5,
      SAT: 6,
    };

    if (!days?.trim()) {
      return [1, 2, 3, 4, 5, 6, 0];
    }

    const requestedDays = days
      .split(',')
      .map((day) => day.trim().toUpperCase())
      .filter(Boolean);

    const result = requestedDays.map(
      (day) => weekdayMap[day],
    );

    if (
      result.some((day) => day === undefined) ||
      new Set(result).size !== result.length
    ) {
      throw new BadRequestException(
        'Invalid days filter. Use MON,TUE,WED,THU,FRI,SAT,SUN',
      );
    }

    return result;
  }

  private normalizePagination(
    limit?: number,
    offset?: number,
  ): { limit: number; offset: number } {
    const normalizedLimit = limit ?? 20;
    const normalizedOffset = offset ?? 0;

    if (
      !Number.isInteger(normalizedLimit) ||
      normalizedLimit < 1 ||
      normalizedLimit > 100
    ) {
      throw new BadRequestException(
        'limit must be between 1 and 100',
      );
    }

    if (
      !Number.isInteger(normalizedOffset) ||
      normalizedOffset < 0
    ) {
      throw new BadRequestException(
        'offset must be zero or greater',
      );
    }

    return {
      limit: normalizedLimit,
      offset: normalizedOffset,
    };
  }

  private async getSchedulingConfiguration(
    campusId: number,
  ): Promise<Schedule> {
    const schedule = await this.scheduleRepository.findOne({
      where: {
        campusId,
        deleted_at: IsNull(),
      },
    });

    if (!schedule) {
      throw new NotFoundException(
        'Scheduling configuration not found for this campus',
      );
    }

    return schedule;
  }

  private getEmployeeFilters(
    query: TeamEmployeeQuery,
  ): EmployeeFilters {
    return {
      search: query.name?.trim() || query.search?.trim(),
      employeeCode: query.employeeCode?.trim(),
    };
  }

  private getScheduleDayType(
    date: string,
    schedule: Schedule,
    holidayMap: Map<string, Holiday>,
  ): TeamScheduleDayType {
    const holiday = holidayMap.get(date);

    if (holiday) {
      return TeamScheduleDayType.HOLIDAY;
    }

    const weekday = new Date(
      `${date}T00:00:00.000Z`,
    ).getUTCDay();

    return this.getWorkingDaySettings(schedule)[weekday]
      ? TeamScheduleDayType.WORKING
      : TeamScheduleDayType.WEEK_OFF;
  }

  private isSchedulingBlocked(
    dayType: TeamScheduleDayType,
    schedule: Schedule,
    holiday?: Holiday,
  ): boolean {
    return (
      dayType === TeamScheduleDayType.WEEK_OFF ||
      (
        dayType === TeamScheduleDayType.HOLIDAY &&
        schedule.blockHolidays &&
        holiday?.blockScheduling === true
      )
    );
  }

  // =========================================================
  // LOGOUT DATE
  // LOGIN uses login_time.
  // LOGOUT uses logout_time.
  // =========================================================

  private getLogoutDate(
    scheduleDate: string,
    loginShift: Shift | null,
    logoutShift: Shift | null,
  ): string | null {
    if (!loginShift || !logoutShift) {
      return null;
    }

    const loginTime = loginShift.loginTime;
    const logoutTime = logoutShift.logoutTime;

    if (!loginTime || !logoutTime) {
      throw new BadRequestException(
        'Login and logout shifts must have their respective times configured.',
      );
    }

    if (loginTime === logoutTime) {
      throw new BadRequestException(
        'Login and logout times cannot be identical',
      );
    }

    return logoutTime < loginTime
      ? this.addDays(scheduleDate, 1)
      : scheduleDate;
  }

  // =========================================================
  // AUDIT HELPERS
  // =========================================================

  private getUserAuditRelation(
    principal: TeamSchedulingPrincipal,
  ): { id: number } | null {
    // Employee JWT sub is an employee ID, not a User ID.
    // Never write it into the User foreign key.
    if (principal.accountType === 'EMPLOYEE') {
      return null;
    }

    return { id: principal.sub };
  }

  private applyScheduleMetadata(
    record: EmployeeSchedule,
    principal: TeamSchedulingPrincipal,
    loginShift: Shift,
    logoutShift: Shift,
  ): void {
    const now = new Date();
    const userRelation = this.getUserAuditRelation(principal);

    record.loginShift = loginShift;
    record.logoutShift = logoutShift;

    record.loginStatus = ScheduleStatus.SCHEDULED;
    record.logoutStatus = ScheduleStatus.SCHEDULED;

    record.loginSource = ScheduleSource.MANAGER;
    record.logoutSource = ScheduleSource.MANAGER;

    record.loginUpdatedAt = now;
    record.logoutUpdatedAt = now;

    record.loginUpdatedBy = userRelation as any;
    record.logoutUpdatedBy = userRelation as any;

    record.loginOverrideReason = null;
    record.logoutOverrideReason = null;

    record.updated_by = String(principal.sub);
  }

  private softDeleteSchedule(
    record: EmployeeSchedule,
    principal: TeamSchedulingPrincipal,
  ): void {
    record.deleted_at = new Date();
    record.updated_by = String(principal.sub);
  }

  // =========================================================
  // RESOLVE PAIRED LOGOUT
  // =========================================================

  private async resolvePairedLogout(
    campusId: number,
    loginShift: Shift,
    shiftRepository: Repository<Shift>,
    pairMappingRepository: Repository<PairShiftMapping>,
  ): Promise<Shift> {
    const pairMapping = await pairMappingRepository.findOne({
      where: {
        campus: { id: campusId },
        shift: { id: loginShift.id },
        deleted_at: IsNull(),
      },
      relations: {
        shift: true,
        pairedShift: true,
      },
    });

    if (!pairMapping) {
      throw new BadRequestException(
        `No active logout mapping found for login shift ${loginShift.id}`,
      );
    }

    const mappedLogout = await shiftRepository.findOne({
      where: {
        id: pairMapping.pairedShift.id,
        campus: { id: campusId },
        deleted_at: IsNull(),
      },
    });

    if (
      !mappedLogout ||
      mappedLogout.shiftDirection !== ShiftDirection.LOGOUT
    ) {
      throw new BadRequestException(
        `The mapped logout shift for login shift ${loginShift.id} is invalid or inactive`,
      );
    }

    return mappedLogout;
  }

  private getEmployeeFiltersForRows(
    query: TeamEmployeeQuery,
  ): EmployeeFilters {
    return {
      search: query.name?.trim() || query.search?.trim(),
      employeeCode: query.employeeCode?.trim(),
    };
  }

  // =========================================================
  // RESOLVE AUTHENTICATED EMPLOYEE
  // =========================================================

  private async getAuthenticatedEmployeeId(
    principal: TeamSchedulingPrincipal,
  ): Promise<number> {
    if (principal.accountType === 'EMPLOYEE') {
      return principal.sub;
    }

    const mapping =
      await this.userEmployeeMappingRepository.findOne({
        where: {
          user: { id: principal.sub },
          campus: { id: principal.campusId },
          deleted_at: IsNull(),
        },
        relations: {
          employee: true,
        },
      });

    if (
      !mapping ||
      !mapping.employee ||
      mapping.employee.deleted_at
    ) {
      throw new NotFoundException(
        'No active employee mapping found for this user and campus',
      );
    }

    return mapping.employee.id;
  }

  // =========================================================
  // VERIFY MANAGER ACCESS
  // =========================================================

  private async verifyManagerAccess(
    principal: TeamSchedulingPrincipal,
    projectId: number,
  ): Promise<number> {
    const employeeId = await this.getAuthenticatedEmployeeId(
      principal,
    );

    const managerAccess =
      await this.projectEmployeeMappingRepository
        .createQueryBuilder('mapping')
        .innerJoin('mapping.employee', 'employee')
        .innerJoin('mapping.project', 'project')
        .innerJoin('mapping.campus', 'campus')
        .where('mapping.employee_id = :employeeId', {
          employeeId,
        })
        .andWhere('mapping.project_id = :projectId', {
          projectId,
        })
        .andWhere('mapping.campus_id = :campusId', {
          campusId: principal.campusId,
        })
        .andWhere('mapping.mapping_type = :mappingType', {
          mappingType: ProjectEmployeeMappingType.MANAGER,
        })
        .andWhere('mapping.deleted_at IS NULL')
        .andWhere('employee.deleted_at IS NULL')
        .andWhere('project.deleted_at IS NULL')
        .andWhere('campus.deleted_at IS NULL')
        .getOne();

    if (!managerAccess) {
      throw new ForbiddenException(
        'You do not have manager access to this project',
      );
    }

    return employeeId;
  }

  // =========================================================
  // GET ALL PROJECT EMPLOYEES
  // =========================================================

  private async getAllProjectEmployeeRows(
    principal: TeamSchedulingPrincipal,
    projectId: number,
    filters: EmployeeFilters = {},
  ): Promise<ProjectEmployee[]> {
    const campusId = principal.campusId;

    await this.verifyManagerAccess(principal, projectId);

    const query = this.projectEmployeeMappingRepository
      .createQueryBuilder('mapping')
      .innerJoin('mapping.employee', 'employee')
      .innerJoin('mapping.project', 'project')
      .innerJoin('mapping.campus', 'campus')
      .where('mapping.project_id = :projectId', {
        projectId,
      })
      .andWhere('mapping.campus_id = :campusId', {
        campusId,
      })
      .andWhere(
        'mapping.mapping_type IN (:...mappingTypes)',
        {
          mappingTypes: [
            ProjectEmployeeMappingType.MANAGER,
            ProjectEmployeeMappingType.SPOC,
          ],
        },
      )
      .andWhere('mapping.deleted_at IS NULL')
      .andWhere('employee.deleted_at IS NULL')
      .andWhere('project.deleted_at IS NULL')
      .andWhere('campus.deleted_at IS NULL')
      .select('employee.id', 'employeeId')
      .addSelect('employee.employeeName', 'employeeName')
      .addSelect('employee.employeeId', 'employeeCode')
      .addSelect('mapping.mappingType', 'mappingType')
      .orderBy('employee.employeeName', 'ASC');

    if (filters.search?.trim()) {
      query.andWhere(
        'LOWER(employee.employeeName) LIKE LOWER(:nameSearch)',
        {
          nameSearch: `%${filters.search.trim()}%`,
        },
      );
    }

    if (filters.employeeCode?.trim()) {
      query.andWhere(
        'LOWER(employee.employeeId) LIKE LOWER(:codeSearch)',
        {
          codeSearch: `%${filters.employeeCode.trim()}%`,
        },
      );
    }

    const rows = await query.getRawMany();

    const employeeMap = new Map<number, ProjectEmployee>();

    for (const row of rows) {
      const id = Number(row.employeeId);
      const mappingType = String(row.mappingType);

      const existing = employeeMap.get(id);

      if (existing) {
        if (!existing.mappingType.includes(mappingType)) {
          existing.mappingType =
            `${existing.mappingType}, ${mappingType}`;
        }
      } else {
        employeeMap.set(id, {
          id,
          employeeName: row.employeeName,
          employeeCode: row.employeeCode,
          mappingType,
        });
      }
    }

    return Array.from(employeeMap.values()).sort((a, b) =>
      String(a.employeeName).localeCompare(
        String(b.employeeName),
      ),
    );
  }

  // =========================================================
  // GET MANAGER PROJECTS
  // =========================================================

  async getManagerProjects(
    principal: TeamSchedulingPrincipal,
  ) {
    const campusId = principal.campusId;

    const employeeId = await this.getAuthenticatedEmployeeId(
      principal,
    );

    const mappings = await this.projectEmployeeMappingRepository
      .createQueryBuilder('mapping')
      .innerJoin('mapping.employee', 'employee')
      .innerJoin('mapping.project', 'project')
      .innerJoin('mapping.campus', 'campus')
      .where('mapping.employee_id = :employeeId', {
        employeeId,
      })
      .andWhere('mapping.campus_id = :campusId', {
        campusId,
      })
      .andWhere('mapping.mapping_type = :mappingType', {
        mappingType: ProjectEmployeeMappingType.MANAGER,
      })
      .andWhere('mapping.deleted_at IS NULL')
      .andWhere('employee.deleted_at IS NULL')
      .andWhere('project.deleted_at IS NULL')
      .andWhere('campus.deleted_at IS NULL')
      .select('project.id', 'projectId')
      .addSelect('project.projectName', 'projectName')
      .distinct(true)
      .orderBy('project.projectName', 'ASC')
      .getRawMany();

    return {
      employeeId,
      projects: mappings.map((mapping) => ({
        id: Number(mapping.projectId),
        projectName: mapping.projectName,
      })),
    };
  }

  // =========================================================
  // GET PROJECT EMPLOYEES
  // =========================================================

  async getProjectEmployees(
    principal: TeamSchedulingPrincipal,
    projectId: number,
    query: TeamEmployeeQuery = {},
  ) {
    const limit =
      query.limit === undefined || query.limit === ''
        ? 20
        : Number(query.limit);

    const offset =
      query.offset === undefined || query.offset === ''
        ? 0
        : Number(query.offset);

    const pagination = this.normalizePagination(
      limit,
      offset,
    );

    const employees = await this.getAllProjectEmployeeRows(
      principal,
      projectId,
      this.getEmployeeFilters(query),
    );

    const total = employees.length;

    return {
      projectId,
      employees: employees.slice(
        pagination.offset,
        pagination.offset + pagination.limit,
      ),
      pagination: {
        total,
        limit: pagination.limit,
        offset: pagination.offset,
        hasMore:
          pagination.offset + pagination.limit < total,
      },
    };
  }

  // =========================================================
  // GET PROJECT SHIFT OPTIONS
  // =========================================================

  async getProjectShiftOptions(
    principal: TeamSchedulingPrincipal,
    projectId: number,
  ) {
    const campusId = principal.campusId;

    await this.verifyManagerAccess(principal, projectId);

    const schedule = await this.getSchedulingConfiguration(
      campusId,
    );

    const shifts = await this.dataSource
      .getRepository(Shift)
      .find({
        where: {
          campus: { id: campusId },
          deleted_at: IsNull(),
        },
        order: {
          shiftDirection: 'ASC',
          loginTime: 'ASC',
          logoutTime: 'ASC',
        },
      });

    const loginShifts = shifts.filter(
      (shift) =>
        shift.shiftDirection === ShiftDirection.LOGIN,
    );

    const logoutShifts = shifts.filter(
      (shift) =>
        shift.shiftDirection === ShiftDirection.LOGOUT,
    );

    if (schedule.interlockLoginLogout) {
      return {
        projectId,
        campusId,
        interlockLoginLogout: true,
        loginShifts,
        logoutShifts,
        shiftPairs: [],
      };
    }

    const pairMappings = loginShifts.length
      ? await this.pairShiftMappingRepository.find({
          where: {
            campus: { id: campusId },
            shift: {
              id: In(loginShifts.map((shift) => shift.id)),
            },
            deleted_at: IsNull(),
          },
          relations: {
            shift: true,
            pairedShift: true,
          },
        })
      : [];

    const activeShiftMap = new Map(
      shifts.map((shift) => [shift.id, shift]),
    );

    const shiftPairs = pairMappings
      .filter((mapping) => {
        const login = activeShiftMap.get(
          mapping.shift.id,
        );

        const logout = activeShiftMap.get(
          mapping.pairedShift.id,
        );

        return (
          login?.shiftDirection === ShiftDirection.LOGIN &&
          logout?.shiftDirection === ShiftDirection.LOGOUT
        );
      })
      .map((mapping) => ({
        loginShift: {
          id: mapping.shift.id,
          shiftName: mapping.shift.shiftName,
          cabTime: mapping.shift.loginTime ?? '',
        },
        logoutShift: {
          id: mapping.pairedShift.id,
          shiftName: mapping.pairedShift.shiftName,
          cabTime: mapping.pairedShift.logoutTime ?? '',
        },
      }));

    return {
      projectId,
      campusId,
      interlockLoginLogout: false,
      loginShifts: shiftPairs.map(
        (pair) => pair.loginShift,
      ),
      logoutShifts: [],
      shiftPairs,
    };
  }

  // =========================================================
  // GET PROJECT WEEK
  // =========================================================

  async getProjectWeek(
    principal: TeamSchedulingPrincipal,
    projectId: number,
    query: TeamWeekQuery,
  ) {
    const campusId = principal.campusId;

    const startDate = query.startDate?.trim();

    if (!startDate) {
      throw new BadRequestException(
        'startDate query parameter is required',
      );
    }

    this.validateMonday(startDate, 'startDate');

    const limit =
      query.limit === undefined || query.limit === ''
        ? 20
        : Number(query.limit);

    const offset =
      query.offset === undefined || query.offset === ''
        ? 0
        : Number(query.offset);

    const pagination = this.normalizePagination(
      limit,
      offset,
    );

    const selectedDays = Array.isArray(query.days)
      ? query.days.join(',')
      : query.days;

    const selectedWeekdays = this.getWeekdayNumbers(
      selectedDays,
    );

    const filters: WeekFilters = {
      ...this.getEmployeeFilters(query),
      days: selectedDays,
    };

    const weekEndDate = this.addDays(startDate, 6);

    const allEmployees = await this.getAllProjectEmployeeRows(
      principal,
      projectId,
    );

    const filteredEmployees = filters.search || filters.employeeCode
      ? allEmployees.filter((employee) => {
          const nameMatches = !filters.search ||
            employee.employeeName
              .toLowerCase()
              .includes(filters.search.toLowerCase());

          const codeMatches = !filters.employeeCode ||
            employee.employeeCode
              .toLowerCase()
              .includes(filters.employeeCode.toLowerCase());

          return nameMatches && codeMatches;
        })
      : allEmployees;

    const totalEmployees = allEmployees.length;
    const filteredTotal = filteredEmployees.length;

    const employees = filteredEmployees.slice(
      pagination.offset,
      pagination.offset + pagination.limit,
    );

    const schedule = await this.getSchedulingConfiguration(
      campusId,
    );

    const today = this.getIndiaDate();

    const maxAdvanceDate = this.getMaxAdvanceDate(
      today,
      schedule.maxAdvanceDays,
    );

    const holidays = await this.holidayRepository.find({
      where: {
        campusId,
        date: Between(startDate, weekEndDate),
        deleted_at: IsNull(),
      },
    });

    const holidayMap = new Map(
      holidays.map((holiday) => [holiday.date, holiday]),
    );

    const allEmployeeIds = allEmployees.map(
      (employee) => employee.id,
    );

    const savedSchedules = allEmployeeIds.length
      ? await this.employeeScheduleRepository.find({
          where: {
            campus: { id: campusId },
            project: { id: projectId },
            employee: { id: In(allEmployeeIds) },
            scheduleDate: Between(startDate, weekEndDate),
            deleted_at: IsNull(),
          },
          relations: {
            employee: true,
            loginShift: true,
            logoutShift: true,
          },
        })
      : [];

    const savedScheduleMap = new Map(
      savedSchedules.map((item) => [
        `${item.employee.id}_${item.scheduleDate}`,
        item,
      ]),
    );

    const weekdays = this.getWeekdayNames();

    const buildDays = (employeeId: number): WeekDay[] => {
      return Array.from({ length: 7 }, (_, index) => {
        const date = this.addDays(startDate, index);

        const weekday = new Date(
          `${date}T00:00:00.000Z`,
        ).getUTCDay();

        const holiday = holidayMap.get(date);

        const savedSchedule = savedScheduleMap.get(
          `${employeeId}_${date}`,
        );

        const dayType = this.getScheduleDayType(
          date,
          schedule,
          holidayMap,
        );

        const blocked = this.isSchedulingBlocked(
          dayType,
          schedule,
          holiday,
        );

        return {
          date,
          dayName: weekdays[weekday],
          dayType,
          holidayName: holiday?.name ?? null,
          isSchedulingBlocked: blocked,
          isWithinAdvanceLimit:
            date >= today && date <= maxAdvanceDate,
          savedScheduleId: savedSchedule?.id ?? null,

          loginShift: savedSchedule?.loginShift
            ? {
                id: savedSchedule.loginShift.id,
                shiftName: savedSchedule.loginShift.shiftName ?? '',
                cabTime: savedSchedule.loginShift.loginTime ?? '',
              }
            : null,

          logoutShift: savedSchedule?.logoutShift
            ? {
                id: savedSchedule.logoutShift.id,
                shiftName: savedSchedule.logoutShift.shiftName ?? '',
                cabTime: savedSchedule.logoutShift.logoutTime ?? '',
              }
            : null,

          logoutDate: savedSchedule?.logoutDate ?? null,
        };
      });
    };

    const resultEmployees = employees.map((employee) => ({
      employeeId: employee.id,
      employeeName: employee.employeeName,
      employeeCode: employee.employeeCode,
      mappingType: employee.mappingType,
      days: buildDays(employee.id),
    }));

    // =======================================================
    // WEEKLY SUMMARY - FULL PROJECT POPULATION
    // =======================================================

    let fullyScheduled = 0;
    let notYetScheduled = 0;
    let employeesEvaluated = 0;

    for (const employee of allEmployees) {
      const days = buildDays(employee.id);

      const applicableDays = days.filter((day) => {
        const weekday = new Date(
          `${day.date}T00:00:00.000Z`,
        ).getUTCDay();

        return (
          selectedWeekdays.includes(weekday) &&
          day.dayType === TeamScheduleDayType.WORKING &&
          !day.isSchedulingBlocked &&
          day.isWithinAdvanceLimit
        );
      });

      if (applicableDays.length === 0) {
        continue;
      }

      employeesEvaluated++;

      const employeeFullyScheduled = applicableDays.every(
        (day) =>
          day.loginShift !== null &&
          day.logoutShift !== null,
      );

      if (employeeFullyScheduled) {
        fullyScheduled++;
      } else {
        notYetScheduled++;
      }
    }

    // =======================================================
    // SHIFT COUNTS - FULL PROJECT POPULATION
    // Count distinct employees on configured working days.
    // =======================================================

    const shiftCountMap = new Map<
      number,
      {
        shiftId: number;
        shiftName: string;
        cabTime: string;
        shiftDirection: ShiftDirection;
        employeeIds: Set<number>;
      }
    >();

    for (const record of savedSchedules) {
      const weekday = new Date(
        `${record.scheduleDate}T00:00:00.000Z`,
      ).getUTCDay();

      const dayType = this.getScheduleDayType(
        record.scheduleDate,
        schedule,
        holidayMap,
      );

      if (
        !selectedWeekdays.includes(weekday) ||
        dayType !== TeamScheduleDayType.WORKING
      ) {
        continue;
      }

      const employeeId = record.employee.id;

      for (const shift of [
        record.loginShift,
        record.logoutShift,
      ]) {
        if (!shift) {
          continue;
        }

        let entry = shiftCountMap.get(shift.id);

        if (!entry) {
          const cabTime =
            shift.shiftDirection === ShiftDirection.LOGIN
              ? shift.loginTime ?? ''
              : shift.logoutTime ?? '';

          entry = {
            shiftId: shift.id,
            shiftName: shift.shiftName ?? '',
            cabTime,
            shiftDirection: shift.shiftDirection,
            employeeIds: new Set<number>(),
          };

          shiftCountMap.set(shift.id, entry);
        }

        entry.employeeIds.add(employeeId);
      }
    }

    const shiftCounts = Array.from(
      shiftCountMap.values(),
    )
      .map((entry) => ({
        shiftId: entry.shiftId,
        shiftName: entry.shiftName,
        cabTime: entry.cabTime,
        shiftDirection: entry.shiftDirection,
        employeeCount: entry.employeeIds.size,
      }))
      .sort((a, b) => {
        const timeCompare = a.cabTime.localeCompare(
          b.cabTime,
        );

        return timeCompare !== 0
          ? timeCompare
          : a.shiftName.localeCompare(b.shiftName);
      });

    return {
      projectId,
      weekStartDate: startDate,
      weekEndDate,
      maxAdvanceDate,
      interlockLoginLogout: schedule.interlockLoginLogout,

      employees: resultEmployees,

      pagination: {
        total: filteredTotal,
        limit: pagination.limit,
        offset: pagination.offset,
        hasMore:
          pagination.offset + pagination.limit <
          filteredTotal,
      },

      summary: {
        activeHeadcount: totalEmployees,
        fullyScheduled,
        notYetScheduled,
        employeesEvaluated,
        staffingTargetConfigured: false,
        staffingTarget: null,
      },

      shiftCounts,
      selectedDays: selectedWeekdays,
    };
  }

  // =========================================================
  // IMMEDIATE BULK ASSIGNMENT / CLEAR
  // =========================================================

  async bulkAssignTeamSchedule(
    principal: TeamSchedulingPrincipal,
    projectId: number,
    dto: BulkAssignTeamScheduleDto,
  ) {
    const campusId = principal.campusId;

    this.validateDate(dto.date, 'date');

    if (!dto.employeeIds?.length) {
      throw new BadRequestException(
        'At least one employee must be selected',
      );
    }

    if (
      new Set(dto.employeeIds).size !== dto.employeeIds.length
    ) {
      throw new BadRequestException(
        'Duplicate employee IDs were submitted',
      );
    }

    if (dto.action !== 'ASSIGN' && dto.action !== 'CLEAR') {
      throw new BadRequestException(
        'Action must be ASSIGN or CLEAR',
      );
    }

    if (
      dto.action === 'CLEAR' &&
      (
        dto.loginShiftId != null ||
        dto.logoutShiftId != null
      )
    ) {
      throw new BadRequestException(
        'Do not provide shift IDs when clearing assignments',
      );
    }

    const allEmployees = await this.getAllProjectEmployeeRows(
      principal,
      projectId,
    );

    const allowedEmployeeIds = new Set(
      allEmployees.map((employee) => employee.id),
    );

    for (const employeeId of dto.employeeIds) {
      if (!allowedEmployeeIds.has(employeeId)) {
        throw new ForbiddenException(
          `Employee ${employeeId} does not belong to this project`,
        );
      }
    }

    const schedule = await this.getSchedulingConfiguration(
      campusId,
    );

    const today = this.getIndiaDate();

    if (dto.date < today) {
      throw new BadRequestException(
        `Past schedule date ${dto.date} cannot be modified`,
      );
    }

    const maxAdvanceDate = this.getMaxAdvanceDate(
      today,
      schedule.maxAdvanceDays,
    );

    return this.dataSource.transaction(async (manager) => {
      const employeeScheduleRepository =
        manager.getRepository(EmployeeSchedule);

      const shiftRepository = manager.getRepository(Shift);

      const pairMappingRepository =
        manager.getRepository(PairShiftMapping);

      const existingRecords =
        await employeeScheduleRepository.find({
          where: {
            employee: { id: In(dto.employeeIds) },
            scheduleDate: dto.date,
            deleted_at: IsNull(),
          },
          relations: {
            employee: true,
            campus: true,
            project: true,
            loginShift: true,
            logoutShift: true,
          },
        });

      const existingRecordMap = new Map(
        existingRecords.map((record) => [
          record.employee.id,
          record,
        ]),
      );

      for (const record of existingRecords) {
        if (
          record.project.id !== projectId ||
          record.campus.id !== campusId
        ) {
          throw new ConflictException(
            `Employee ${record.employee.id} already has a schedule on ${dto.date} under another project`,
          );
        }
      }

      // -------------------------------------------------------
      // CLEAR: soft-delete existing records.
      // -------------------------------------------------------

      if (dto.action === 'CLEAR') {
        const recordsToClear: EmployeeSchedule[] = [];

        for (const employeeId of dto.employeeIds) {
          const existingRecord =
            existingRecordMap.get(employeeId);

          if (!existingRecord) {
            continue;
          }

          this.softDeleteSchedule(existingRecord, principal);
          recordsToClear.push(existingRecord);
        }

        const clearedRecords = recordsToClear.length
          ? await employeeScheduleRepository.save(recordsToClear)
          : [];

        return {
          message: 'Assignments cleared successfully',
          action: 'CLEAR',
          projectId,
          date: dto.date,
          employeesSubmitted: dto.employeeIds.length,
          employeesUpdated: clearedRecords.length,
          dailyRecordsSaved: clearedRecords.length,
        };
      }

      // -------------------------------------------------------
      // ASSIGN validation.
      // -------------------------------------------------------

      if (dto.date > maxAdvanceDate) {
        throw new BadRequestException(
          `Cannot assign shifts beyond ${maxAdvanceDate}`,
        );
      }

      const weekday = new Date(
        `${dto.date}T00:00:00.000Z`,
      ).getUTCDay();

      if (!this.getWorkingDaySettings(schedule)[weekday]) {
        throw new BadRequestException(
          `Scheduling is not allowed on ${dto.date} because it is a weekly off`,
        );
      }

      const holiday = await manager
        .getRepository(Holiday)
        .findOne({
          where: {
            campusId,
            date: dto.date,
            deleted_at: IsNull(),
          },
        });

      if (
        holiday &&
        schedule.blockHolidays &&
        holiday.blockScheduling
      ) {
        throw new BadRequestException(
          `Scheduling is blocked on ${dto.date} because of holiday: ${holiday.name}`,
        );
      }

      // -------------------------------------------------------
      // Interlocking rules.
      // -------------------------------------------------------

      let loginShift: Shift | null = null;
      let logoutShift: Shift | null = null;

      if (schedule.interlockLoginLogout) {
        if (
          dto.loginShiftId == null ||
          dto.logoutShiftId == null
        ) {
          throw new BadRequestException(
            'Both login and logout shifts are required when independent login/logout is enabled',
          );
        }

        const shifts = await shiftRepository.find({
          where: {
            id: In([
              dto.loginShiftId,
              dto.logoutShiftId,
            ]),
            campus: { id: campusId },
            deleted_at: IsNull(),
          },
        });

        const shiftMap = new Map(
          shifts.map((shift) => [shift.id, shift]),
        );

        loginShift = shiftMap.get(dto.loginShiftId) ?? null;
        logoutShift = shiftMap.get(dto.logoutShiftId) ?? null;

        if (
          !loginShift ||
          loginShift.shiftDirection !== ShiftDirection.LOGIN
        ) {
          throw new BadRequestException(
            `Invalid LOGIN shift ${dto.loginShiftId}`,
          );
        }

        if (
          !logoutShift ||
          logoutShift.shiftDirection !== ShiftDirection.LOGOUT
        ) {
          throw new BadRequestException(
            `Invalid LOGOUT shift ${dto.logoutShiftId}`,
          );
        }
      } else {
        if (
          dto.loginShiftId == null ||
          dto.logoutShiftId != null
        ) {
          throw new BadRequestException(
            'When independent login/logout is disabled, provide only a login shift. The mapped logout is resolved automatically',
          );
        }

        loginShift = await shiftRepository.findOne({
          where: {
            id: dto.loginShiftId,
            campus: { id: campusId },
            deleted_at: IsNull(),
          },
        });

        if (
          !loginShift ||
          loginShift.shiftDirection !== ShiftDirection.LOGIN
        ) {
          throw new BadRequestException(
            `Invalid LOGIN shift ${dto.loginShiftId}`,
          );
        }

        logoutShift = await this.resolvePairedLogout(
          campusId,
          loginShift,
          shiftRepository,
          pairMappingRepository,
        );
      }

      if (!loginShift || !logoutShift) {
        throw new BadRequestException(
          'Both shifts must be resolved before saving',
        );
      }

      const logoutDate = this.getLogoutDate(
        dto.date,
        loginShift,
        logoutShift,
      );

      // -------------------------------------------------------
      // Prepare one shared record per employee.
      // -------------------------------------------------------

      const recordsToSave: EmployeeSchedule[] = [];

      for (const employeeId of dto.employeeIds) {
        let record = existingRecordMap.get(employeeId);

        if (!record) {
          record = employeeScheduleRepository.create({
            campus: { id: campusId } as any,
            project: { id: projectId } as any,
            employee: { id: employeeId } as any,
            scheduleDate: dto.date,
            created_by: String(principal.sub),
          });
        }

        record.campus = { id: campusId } as any;
        record.project = { id: projectId } as any;
        record.employee = { id: employeeId } as any;
        record.scheduleDate = dto.date;
        record.logoutDate = logoutDate;

        record.deleted_at = undefined;

        this.applyScheduleMetadata(
          record,
          principal,
          loginShift,
          logoutShift,
        );

        recordsToSave.push(record);
      }

      const savedRecords =
        await employeeScheduleRepository.save(recordsToSave);

      return {
        message: 'Assignments saved successfully',
        action: 'ASSIGN',
        projectId,
        date: dto.date,
        interlockLoginLogout: schedule.interlockLoginLogout,
        employeesSubmitted: dto.employeeIds.length,
        employeesSaved: savedRecords.length,
        loginShiftId: loginShift.id,
        logoutShiftId: logoutShift.id,
        logoutDate,
      };
    });
  }

  // =========================================================
  // BULK SAVE PROJECT WEEK
  // =========================================================

  async bulkSaveProjectWeek(
    principal: TeamSchedulingPrincipal,
    projectId: number,
    dto: BulkSaveTeamScheduleDto,
  ) {
    const campusId = principal.campusId;

    this.validateMonday(
      dto.weekStartDate,
      'weekStartDate',
    );

    const weekEndDate = this.addDays(
      dto.weekStartDate,
      6,
    );

    if (!dto.employees?.length) {
      throw new BadRequestException(
        'At least one employee must be provided',
      );
    }

    const allEmployees = await this.getAllProjectEmployeeRows(
      principal,
      projectId,
    );

    const allowedEmployeeIds = new Set(
      allEmployees.map((employee) => employee.id),
    );

    const submittedEmployeeIds = dto.employees.map(
      (employee) => employee.employeeId,
    );

    if (
      new Set(submittedEmployeeIds).size !==
      submittedEmployeeIds.length
    ) {
      throw new BadRequestException(
        'Duplicate employees were submitted',
      );
    }

    const expectedDates = Array.from(
      { length: 7 },
      (_, index) => this.addDays(dto.weekStartDate, index),
    );

    for (const employee of dto.employees) {
      if (!allowedEmployeeIds.has(employee.employeeId)) {
        throw new ForbiddenException(
          `Employee ${employee.employeeId} does not belong to this project`,
        );
      }

      if (!employee.days || employee.days.length !== 7) {
        throw new BadRequestException(
          `Employee ${employee.employeeId} must have exactly seven days`,
        );
      }

      const submittedDates = employee.days.map(
        (day) => day.date,
      );

      for (const date of submittedDates) {
        this.validateDate(date, 'day date');
      }

      if (
        new Set(submittedDates).size !== 7 ||
        expectedDates.some(
          (expectedDate) => !submittedDates.includes(expectedDate),
        )
      ) {
        throw new BadRequestException(
          `Employee ${employee.employeeId} must have seven consecutive dates from Monday to Sunday`,
        );
      }
    }

    const schedule = await this.getSchedulingConfiguration(
      campusId,
    );

    const today = this.getIndiaDate();

    const maxAdvanceDate = this.getMaxAdvanceDate(
      today,
      schedule.maxAdvanceDays,
    );

    const holidays = await this.holidayRepository.find({
      where: {
        campusId,
        date: Between(dto.weekStartDate, weekEndDate),
        deleted_at: IsNull(),
      },
    });

    const holidayMap = new Map(
      holidays.map((holiday) => [holiday.date, holiday]),
    );

    const requestedShiftIds = Array.from(
      new Set(
        dto.employees.flatMap((employee) =>
          employee.days.flatMap((day) => [
            day.loginShiftId,
            day.logoutShiftId,
          ]),
        ),
      ),
    ).filter(
      (id): id is number =>
        typeof id === 'number' &&
        Number.isInteger(id) &&
        id > 0,
    );

    return this.dataSource.transaction(async (manager) => {
      const shiftRepository = manager.getRepository(Shift);

      const pairMappingRepository =
        manager.getRepository(PairShiftMapping);

      const employeeScheduleRepository =
        manager.getRepository(EmployeeSchedule);

      const employeeIds = dto.employees.map(
        (employee) => employee.employeeId,
      );

      const existingRecords =
        await employeeScheduleRepository.find({
          where: {
            employee: { id: In(employeeIds) },
            scheduleDate: Between(
              dto.weekStartDate,
              weekEndDate,
            ),
            deleted_at: IsNull(),
          },
          relations: {
            employee: true,
            project: true,
            campus: true,
            loginShift: true,
            logoutShift: true,
          },
        });

      const existingRecordMap = new Map(
        existingRecords.map((record) => [
          `${record.employee.id}_${record.scheduleDate}`,
          record,
        ]),
      );

      const shifts = requestedShiftIds.length
        ? await shiftRepository.find({
            where: {
              id: In(requestedShiftIds),
              campus: { id: campusId },
              deleted_at: IsNull(),
            },
          })
        : [];

      const shiftMap = new Map(
        shifts.map((shift) => [shift.id, shift]),
      );

      // Load login/logout pairs for paired mode.
      const loginShiftIds = Array.from(
        new Set(
          dto.employees.flatMap((employee) =>
            employee.days
              .map((day) => day.loginShiftId)
              .filter(
                (id): id is number =>
                  typeof id === 'number' &&
                  Number.isInteger(id) &&
                  id > 0,
              ),
          ),
        ),
      );

      const pairMappingMap = new Map<
        number,
        PairShiftMapping
      >();

      if (
        !schedule.interlockLoginLogout &&
        loginShiftIds.length
      ) {
        const pairMappings = await pairMappingRepository.find({
          where: {
            campus: { id: campusId },
            shift: { id: In(loginShiftIds) },
            deleted_at: IsNull(),
          },
          relations: {
            shift: true,
            pairedShift: true,
          },
        });

        for (const mapping of pairMappings) {
          pairMappingMap.set(mapping.shift.id, mapping);

          const pairedShift = await shiftRepository.findOne({
            where: {
              id: mapping.pairedShift.id,
              campus: { id: campusId },
              deleted_at: IsNull(),
            },
          });

          if (
            pairedShift &&
            pairedShift.shiftDirection === ShiftDirection.LOGOUT
          ) {
            shiftMap.set(pairedShift.id, pairedShift);
          }
        }
      }

      const recordsToSave: EmployeeSchedule[] = [];
      const recordsToDelete: EmployeeSchedule[] = [];

      let skippedPastRecords = 0;
      const savedEmployeeIds = new Set<number>();

      for (const employee of dto.employees) {
        for (const day of employee.days) {
          const loginShiftId = day.loginShiftId ?? null;
          let logoutShiftId = day.logoutShiftId ?? null;

          const key =
            `${employee.employeeId}_${day.date}`;

          const existingRecord = existingRecordMap.get(key);

          if (
            existingRecord &&
            (
              existingRecord.project.id !== projectId ||
              existingRecord.campus.id !== campusId
            )
          ) {
            throw new ConflictException(
              `Employee ${employee.employeeId} already has a schedule for ${day.date} under another project`,
            );
          }

          // ---------------------------------------------------
          // Past-date protection.
          // ---------------------------------------------------

          if (day.date < today) {
            if (!existingRecord) {
              if (
                loginShiftId !== null ||
                logoutShiftId !== null
              ) {
                throw new BadRequestException(
                  `Cannot assign shifts to past date ${day.date}`,
                );
              }

              skippedPastRecords++;
              continue;
            }

            const unchanged = (
              (existingRecord.loginShift?.id ?? null) === loginShiftId &&
              (existingRecord.logoutShift?.id ?? null) === logoutShiftId
            );

            if (!unchanged) {
              throw new BadRequestException(
                `Past schedule for ${day.date} cannot be modified`,
              );
            }

            skippedPastRecords++;
            continue;
          }

          // ---------------------------------------------------
          // Empty day: do not create an empty row.
          // ---------------------------------------------------

          const hasAnySubmittedShift =
            loginShiftId !== null ||
            logoutShiftId !== null;

          if (!hasAnySubmittedShift) {
            if (existingRecord) {
              this.softDeleteSchedule(
                existingRecord,
                principal,
              );

              recordsToDelete.push(existingRecord);
            }

            continue;
          }

          // ---------------------------------------------------
          // Validate date restrictions.
          // ---------------------------------------------------

          const dayType = this.getScheduleDayType(
            day.date,
            schedule,
            holidayMap,
          );

          const holiday = holidayMap.get(day.date);

          const blocked = this.isSchedulingBlocked(
            dayType,
            schedule,
            holiday,
          );

          if (
            blocked ||
            day.date > maxAdvanceDate
          ) {
            throw new BadRequestException(
              `Shifts cannot be assigned on ${day.date} because scheduling is blocked for this date`,
            );
          }

          // ---------------------------------------------------
          // Validate login shift.
          // ---------------------------------------------------

          let loginShift: Shift | null = null;
          let logoutShift: Shift | null = null;

          if (loginShiftId !== null) {
            loginShift = shiftMap.get(loginShiftId) ?? null;

            if (
              !loginShift ||
              loginShift.shiftDirection !== ShiftDirection.LOGIN
            ) {
              throw new BadRequestException(
                `Invalid or inactive LOGIN shift ${loginShiftId} for campus ${campusId}`,
              );
            }
          }

          // ---------------------------------------------------
          // PAIRED MODE: login required, logout auto-resolved.
          // ---------------------------------------------------

          if (!schedule.interlockLoginLogout) {
            if (loginShiftId === null) {
              throw new BadRequestException(
                `A logout shift cannot be selected without a login shift on ${day.date}`,
              );
            }

            const pairMapping = pairMappingMap.get(
              loginShiftId,
            );

            if (!pairMapping) {
              throw new BadRequestException(
                `No logout shift mapping found for login shift ${loginShiftId}`,
              );
            }

            const mappedLogoutId =
              pairMapping.pairedShift.id;

            if (
              logoutShiftId !== null &&
              logoutShiftId !== mappedLogoutId
            ) {
              throw new BadRequestException(
                `Logout shift does not match the mapped logout shift for login shift ${loginShiftId}`,
              );
            }

            logoutShiftId = mappedLogoutId;
            logoutShift = shiftMap.get(mappedLogoutId) ?? null;

            if (
              !logoutShift ||
              logoutShift.shiftDirection !== ShiftDirection.LOGOUT
            ) {
              throw new BadRequestException(
                `Invalid paired logout shift for login shift ${loginShiftId}`,
              );
            }
          } else {
            // -------------------------------------------------
            // INDEPENDENT MODE: both shifts are mandatory.
            // -------------------------------------------------

            if (
              loginShiftId === null ||
              logoutShiftId === null
            ) {
              throw new BadRequestException(
                `Both login and logout shifts must be selected on ${day.date} when independent login/logout is enabled`,
              );
            }

            logoutShift = shiftMap.get(logoutShiftId) ?? null;

            if (
              !logoutShift ||
              logoutShift.shiftDirection !== ShiftDirection.LOGOUT
            ) {
              throw new BadRequestException(
                `Invalid or inactive LOGOUT shift ${logoutShiftId} for campus ${campusId}`,
              );
            }
          }

          if (!loginShift || !logoutShift) {
            throw new BadRequestException(
              `Both shifts must be resolved for ${day.date}`,
            );
          }

          const logoutDate = this.getLogoutDate(
            day.date,
            loginShift,
            logoutShift,
          );

          // ---------------------------------------------------
          // Update or create shared EmployeeSchedule record.
          // ---------------------------------------------------

          let record = existingRecord;

          if (!record) {
            record = employeeScheduleRepository.create({
              campus: { id: campusId } as any,
              project: { id: projectId } as any,
              employee: {
                id: employee.employeeId,
              } as any,
              scheduleDate: day.date,
              created_by: String(principal.sub),
            });
          }

          record.campus = { id: campusId } as any;
          record.project = { id: projectId } as any;
          record.employee = {
            id: employee.employeeId,
          } as any;

          record.scheduleDate = day.date;
          record.logoutDate = logoutDate;
          record.deleted_at = undefined;

          this.applyScheduleMetadata(
            record,
            principal,
            loginShift,
            logoutShift,
          );

          recordsToSave.push(record);
          savedEmployeeIds.add(employee.employeeId);
        }
      }

      // -------------------------------------------------------
      // Save all updates and soft-deletes in one transaction.
      // -------------------------------------------------------

      if (recordsToDelete.length) {
        await employeeScheduleRepository.save(recordsToDelete);
      }

      const savedRecords = recordsToSave.length
        ? await employeeScheduleRepository.save(recordsToSave)
        : [];

      return {
        message: 'Team schedules saved successfully',
        projectId,
        weekStartDate: dto.weekStartDate,
        weekEndDate,
        employeesSubmitted: dto.employees.length,
        employeesSaved: savedEmployeeIds.size,
        dailyRecordsSaved: savedRecords.length,
        pastRecordsSkipped: skippedPastRecords,
      };
    });
  }
}
