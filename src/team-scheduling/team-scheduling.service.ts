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
  TeamSchedule,
  TeamScheduleDayType,
} from './entities/team-schedule.entity.js';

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

    @InjectRepository(TeamSchedule)
    private readonly teamScheduleRepository: Repository<TeamSchedule>,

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
          cabTime: 'ASC',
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
          cabTime: mapping.shift.cabTime,
        },
        logoutShift: {
          id: mapping.pairedShift.id,
          shiftName: mapping.pairedShift.shiftName,
          cabTime: mapping.pairedShift.cabTime,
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

    // IMPORTANT:
    // Load the complete project population separately.
    // Search filters must not affect KPIs or shift counts.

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
      ? await this.teamScheduleRepository.find({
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

    const workingDaySettings = this.getWorkingDaySettings(
      schedule,
    );

    const buildDays = (employeeId: number): WeekDay[] => {
      return Array.from({ length: 7 }, (_, index) => {
        const date = this.addDays(startDate, index);

        const dateObject = new Date(
          `${date}T00:00:00.000Z`,
        );

        const weekday = dateObject.getUTCDay();

        const holiday = holidayMap.get(date);

        const savedSchedule = savedScheduleMap.get(
          `${employeeId}_${date}`,
        );

        const dayType = holiday
          ? TeamScheduleDayType.HOLIDAY
          : workingDaySettings[weekday]
            ? TeamScheduleDayType.WORKING
            : TeamScheduleDayType.WEEK_OFF;

        const isSchedulingBlocked =
          dayType === TeamScheduleDayType.WEEK_OFF ||
          (
            dayType === TeamScheduleDayType.HOLIDAY &&
            schedule.blockHolidays &&
            holiday?.blockScheduling === true
          );

        return {
          date,
          dayName: weekdays[weekday],
          dayType,
          holidayName: holiday?.name ?? null,
          isSchedulingBlocked,
          isWithinAdvanceLimit:
            date >= today && date <= maxAdvanceDate,
          savedScheduleId: savedSchedule?.id ?? null,

          loginShift: savedSchedule?.loginShift
            ? {
                id: savedSchedule.loginShift.id,
                shiftName: savedSchedule.loginShift.shiftName ?? '',
                cabTime: savedSchedule.loginShift.cabTime,
              }
            : null,

          logoutShift: savedSchedule?.logoutShift
            ? {
                id: savedSchedule.logoutShift.id,
                shiftName: savedSchedule.logoutShift.shiftName ?? '',
                cabTime: savedSchedule.logoutShift.cabTime,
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
    // Distinct employees, not employee-day assignments.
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

      if (
        !selectedWeekdays.includes(weekday) ||
        record.dayType !== TeamScheduleDayType.WORKING
      ) {
        continue;
      }

      const employeeId = record.employee.id;

      const assignedShifts = [
        record.loginShift,
        record.logoutShift,
      ];

      for (const shift of assignedShifts) {
        if (!shift) {
          continue;
        }

        let entry = shiftCountMap.get(shift.id);

        if (!entry) {
          entry = {
            shiftId: shift.id,
            shiftName: shift.shiftName ?? '',
            cabTime: shift.cabTime,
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
  // POST /team-scheduling/projects/:projectId/assignments/bulk
  //
  // Interlock ON : login-only, logout-only or both are accepted.
  //                The side that is not submitted is preserved.
  // Interlock OFF: login only; the backend resolves and saves the
  //                mapped logout shift.
  // =========================================================

  async bulkAssignTeamSchedule(
    principal: TeamSchedulingPrincipal,
    projectId: number,
    dto: BulkAssignTeamScheduleDto,
  ) {
    const campusId = principal.campusId;
    const userId = principal.sub;

    // ---------------------------------------------------------
    // 1. Validate request.
    // ---------------------------------------------------------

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

    if (
      dto.action === 'ASSIGN' &&
      dto.loginShiftId == null &&
      dto.logoutShiftId == null
    ) {
      throw new BadRequestException(
        'At least one shift must be provided for assignment',
      );
    }

    // ---------------------------------------------------------
    // 2. Verify manager access and project membership.
    // ---------------------------------------------------------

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

    // ---------------------------------------------------------
    // 3. Load scheduling configuration.
    // ---------------------------------------------------------

    const schedule = await this.getSchedulingConfiguration(
      campusId,
    );

    const today = this.getIndiaDate();

    // Do not allow any modification to a past date.
    if (dto.date < today) {
      throw new BadRequestException(
        `Past schedule date ${dto.date} cannot be modified`,
      );
    }

    const maxAdvanceDate = this.getMaxAdvanceDate(
      today,
      schedule.maxAdvanceDays,
    );

    // ---------------------------------------------------------
    // 4. Perform the entire batch in one transaction.
    // ---------------------------------------------------------

    return this.dataSource.transaction(async (manager) => {
      const teamScheduleRepository =
        manager.getRepository(TeamSchedule);

      const shiftRepository = manager.getRepository(Shift);

      const pairMappingRepository =
        manager.getRepository(PairShiftMapping);

      const employeeIds = dto.employeeIds;

      // Load existing records for these employees and date.
      const existingRecords = await teamScheduleRepository.find({
        where: {
          employee: { id: In(employeeIds) },
          scheduleDate: dto.date,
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
          record.employee.id,
          record,
        ]),
      );

      // A daily employee record cannot be shared across projects.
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
      // 5. CLEAR action.
      // Preserve the existing row and its dayType.
      // Do not create a new row just to clear it.
      // -------------------------------------------------------

      if (dto.action === 'CLEAR') {
        const recordsToClear: TeamSchedule[] = [];

        for (const employeeId of employeeIds) {
          const existingRecord =
            existingRecordMap.get(employeeId);

          if (!existingRecord) {
            continue;
          }

          existingRecord.loginShift = null;
          existingRecord.logoutShift = null;
          existingRecord.logoutDate = null;
          existingRecord.updated_by = String(userId);

          // Intentionally do not change dayType.
          recordsToClear.push(existingRecord);
        }

        const clearedRecords = recordsToClear.length
          ? await teamScheduleRepository.save(recordsToClear)
          : [];

        return {
          message: 'Assignments cleared successfully',
          action: 'CLEAR',
          projectId,
          date: dto.date,
          employeesSubmitted: employeeIds.length,
          employeesUpdated: clearedRecords.length,
          dailyRecordsSaved: clearedRecords.length,
        };
      }

      // -------------------------------------------------------
      // 6. Validate scheduling date for ASSIGN action.
      // -------------------------------------------------------

      if (dto.date > maxAdvanceDate) {
        throw new BadRequestException(
          `Cannot assign shifts beyond ${maxAdvanceDate}`,
        );
      }

      const weekday = new Date(
        `${dto.date}T00:00:00.000Z`,
      ).getUTCDay();

      const workingDaySettings =
        this.getWorkingDaySettings(schedule);

      if (!workingDaySettings[weekday]) {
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
      // 7. Load and validate the submitted shifts.
      // -------------------------------------------------------

      const requestedShiftIds = [
        dto.loginShiftId,
        dto.logoutShiftId,
      ].filter(
        (id): id is number =>
          typeof id === 'number' &&
          Number.isInteger(id) &&
          id > 0,
      );

      const submittedShifts = requestedShiftIds.length
        ? await shiftRepository.find({
            where: {
              id: In(requestedShiftIds),
              campus: { id: campusId },
              deleted_at: IsNull(),
            },
          })
        : [];

      const shiftMap = new Map(
        submittedShifts.map((shift) => [shift.id, shift]),
      );

      // Shifts being SET by this request.
      // Null means "leave that side as it is".
      let newLogin: Shift | null = null;
      let newLogout: Shift | null = null;

      // -------------------------------------------------------
      // 8. Apply interlocking rules.
      // -------------------------------------------------------

      if (schedule.interlockLoginLogout) {
        // Independent mode: login-only, logout-only or both.
        if (dto.loginShiftId != null) {
          newLogin = shiftMap.get(dto.loginShiftId) ?? null;

          if (
            !newLogin ||
            newLogin.shiftDirection !== ShiftDirection.LOGIN
          ) {
            throw new BadRequestException(
              `Invalid LOGIN shift ${dto.loginShiftId}`,
            );
          }
        }

        if (dto.logoutShiftId != null) {
          newLogout = shiftMap.get(dto.logoutShiftId) ?? null;

          if (
            !newLogout ||
            newLogout.shiftDirection !== ShiftDirection.LOGOUT
          ) {
            throw new BadRequestException(
              `Invalid LOGOUT shift ${dto.logoutShiftId}`,
            );
          }
        }
      } else {
        // Paired mode: client supplies LOGIN only.
        if (
          dto.loginShiftId == null ||
          dto.logoutShiftId != null
        ) {
          throw new BadRequestException(
            'When independent login/logout is disabled, provide only a login shift. The mapped logout shift is resolved by the backend',
          );
        }

        newLogin = shiftMap.get(dto.loginShiftId) ?? null;

        if (
          !newLogin ||
          newLogin.shiftDirection !== ShiftDirection.LOGIN
        ) {
          throw new BadRequestException(
            `Invalid LOGIN shift ${dto.loginShiftId}`,
          );
        }

        const pairMapping =
          await pairMappingRepository.findOne({
            where: {
              campus: { id: campusId },
              shift: { id: newLogin.id },
              deleted_at: IsNull(),
            },
            relations: {
              shift: true,
              pairedShift: true,
            },
          });

        if (!pairMapping) {
          throw new BadRequestException(
            `No active logout mapping found for login shift ${newLogin.id}`,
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
            `The mapped logout shift for login shift ${newLogin.id} is invalid or inactive`,
          );
        }

        newLogout = mappedLogout;
      }

      // -------------------------------------------------------
      // 9. Prepare one daily record per employee.
      // The submitted side replaces the old value; the other side
      // is preserved from the existing record (Interlock ON).
      // -------------------------------------------------------

      const recordsToSave: TeamSchedule[] = [];

      for (const employeeId of employeeIds) {
        const existingRecord =
          existingRecordMap.get(employeeId);

        const finalLogin =
          newLogin ?? existingRecord?.loginShift ?? null;

        const finalLogout =
          newLogout ?? existingRecord?.logoutShift ?? null;

        if (
          finalLogin &&
          finalLogout &&
          finalLogin.cabTime === finalLogout.cabTime
        ) {
          throw new BadRequestException(
            `Login and logout times cannot be identical (employee ${employeeId})`,
          );
        }

        // logoutDate only exists when both shifts exist.
        const logoutDate =
          finalLogin && finalLogout
            ? finalLogout.cabTime < finalLogin.cabTime
              ? this.addDays(dto.date, 1)
              : dto.date
            : null;

        if (existingRecord) {
          existingRecord.dayType = TeamScheduleDayType.WORKING;
          existingRecord.loginShift = finalLogin;
          existingRecord.logoutShift = finalLogout;
          existingRecord.logoutDate = logoutDate;
          existingRecord.updated_by = String(userId);

          recordsToSave.push(existingRecord);
        } else {
          recordsToSave.push(
            teamScheduleRepository.create({
              campus: { id: campusId } as any,
              project: { id: projectId } as any,
              employee: { id: employeeId } as any,
              scheduleDate: dto.date,
              dayType: TeamScheduleDayType.WORKING,
              loginShift: finalLogin,
              logoutShift: finalLogout,
              logoutDate,
              created_by: String(userId),
            }),
          );
        }
      }

      // -------------------------------------------------------
      // 10. Save all employees atomically.
      // Any error rolls back the entire batch.
      // -------------------------------------------------------

      const savedRecords =
        await teamScheduleRepository.save(recordsToSave);

      return {
        message: 'Assignments saved successfully',
        action: 'ASSIGN',
        projectId,
        date: dto.date,
        interlockLoginLogout: schedule.interlockLoginLogout,
        employeesSubmitted: employeeIds.length,
        employeesSaved: savedRecords.length,
        loginShiftId: newLogin?.id ?? null,
        logoutShiftId: newLogout?.id ?? null,
        // Differs per employee in partial saves, so not returned as one value.
        logoutDate: null,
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
    const userId = principal.sub;

    // ---------------------------------------------------------
    // 1. Validate week start date.
    // ---------------------------------------------------------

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

    // ---------------------------------------------------------
    // 2. Verify manager access and project membership.
    // ---------------------------------------------------------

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

    // ---------------------------------------------------------
    // 3. Get scheduling configuration and date limits.
    // ---------------------------------------------------------

    const schedule = await this.getSchedulingConfiguration(
      campusId,
    );

    const today = this.getIndiaDate();

    const maxAdvanceDate = this.getMaxAdvanceDate(
      today,
      schedule.maxAdvanceDays,
    );

    const workingDaySettings = this.getWorkingDaySettings(
      schedule,
    );

    // ---------------------------------------------------------
    // 4. Load holidays.
    // ---------------------------------------------------------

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

    // ---------------------------------------------------------
    // 5. Collect submitted shift IDs.
    // ---------------------------------------------------------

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

    // ---------------------------------------------------------
    // 6. Execute save inside one transaction.
    // ---------------------------------------------------------

    return this.dataSource.transaction(async (manager) => {
      const shiftRepository = manager.getRepository(Shift);

      const pairMappingRepository =
        manager.getRepository(PairShiftMapping);

      const teamScheduleRepository =
        manager.getRepository(TeamSchedule);

      const employeeIds = dto.employees.map(
        (employee) => employee.employeeId,
      );

      const existingRecords = await teamScheduleRepository.find({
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

      // Load active campus shifts supplied by the client.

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

      // -------------------------------------------------------
      // 7. Load campus-wide Login -> Logout mappings.
      // -------------------------------------------------------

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

      let pairMappingMap = new Map<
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

        pairMappingMap = new Map(
          pairMappings.map((mapping) => [
            mapping.shift.id,
            mapping,
          ]),
        );

        const pairedShiftIds = Array.from(
          new Set(
            pairMappings.map(
              (mapping) => mapping.pairedShift.id,
            ),
          ),
        );

        if (pairedShiftIds.length) {
          const pairedShifts = await shiftRepository.find({
            where: {
              id: In(pairedShiftIds),
              campus: { id: campusId },
              deleted_at: IsNull(),
            },
          });

          for (const shift of pairedShifts) {
            shiftMap.set(shift.id, shift);
          }
        }
      }

      // -------------------------------------------------------
      // 8. Validate and prepare all seven daily records.
      // -------------------------------------------------------

      const finalRecords: TeamSchedule[] = [];

      let skippedPastRecords = 0;

      const savedEmployeeIds = new Set<number>();

      for (const employee of dto.employees) {
        for (const day of employee.days) {
          const loginShiftId = day.loginShiftId ?? null;

          let logoutShiftId = day.logoutShiftId ?? null;

          const existingRecord = existingRecordMap.get(
            `${employee.employeeId}_${day.date}`,
          );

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

            if (
              existingRecord.project.id !== projectId ||
              existingRecord.campus.id !== campusId
            ) {
              throw new ConflictException(
                `Employee ${employee.employeeId} already has a schedule for ${day.date} under another project`,
              );
            }

            const existingLoginId =
              existingRecord.loginShift?.id ?? null;

            const existingLogoutId =
              existingRecord.logoutShift?.id ?? null;

            const unchanged = schedule.interlockLoginLogout
              ? (
                  existingLoginId === loginShiftId &&
                  existingLogoutId === logoutShiftId
                )
              : existingLoginId === loginShiftId;

            if (!unchanged) {
              throw new BadRequestException(
                `Past schedule for ${day.date} cannot be modified`,
              );
            }

            skippedPastRecords++;
            continue;
          }

          // ---------------------------------------------------
          // Determine day type.
          // ---------------------------------------------------

          const dateObject = new Date(
            `${day.date}T00:00:00.000Z`,
          );

          const weekday = dateObject.getUTCDay();

          const holiday = holidayMap.get(day.date);

          const dayType = holiday
            ? TeamScheduleDayType.HOLIDAY
            : workingDaySettings[weekday]
              ? TeamScheduleDayType.WORKING
              : TeamScheduleDayType.WEEK_OFF;

          const isBlockedHoliday =
            dayType === TeamScheduleDayType.HOLIDAY &&
            schedule.blockHolidays &&
            holiday?.blockScheduling === true;

          const isOutsideAdvanceLimit =
            day.date > maxAdvanceDate;

          const hasAnyShift =
            loginShiftId !== null ||
            logoutShiftId !== null;

          if (
            hasAnyShift &&
            (
              dayType === TeamScheduleDayType.WEEK_OFF ||
              isBlockedHoliday ||
              isOutsideAdvanceLimit
            )
          ) {
            throw new BadRequestException(
              `Shifts cannot be assigned on ${day.date} because scheduling is blocked for this date`,
            );
          }

          let loginShift: Shift | null = null;
          let logoutShift: Shift | null = null;
          let logoutDate: string | null = null;

          // ---------------------------------------------------
          // Validate Login shift.
          // ---------------------------------------------------

          if (loginShiftId !== null) {
            loginShift = shiftMap.get(loginShiftId) ?? null;

            if (!loginShift) {
              throw new BadRequestException(
                `Invalid or inactive login shift ${loginShiftId} for campus ${campusId}`,
              );
            }

            if (
              loginShift.shiftDirection !== ShiftDirection.LOGIN
            ) {
              throw new BadRequestException(
                `Shift ${loginShiftId} must be a LOGIN shift`,
              );
            }
          }

          // ---------------------------------------------------
          // INTERLOCKING OFF
          // Login is selected; Logout is resolved automatically.
          // ---------------------------------------------------

          if (!schedule.interlockLoginLogout) {
            if (loginShiftId !== null) {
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

              // If frontend submits an OUT shift, it must
              // match the actual campus mapping.

              if (
                logoutShiftId !== null &&
                logoutShiftId !== mappedLogoutId
              ) {
                throw new BadRequestException(
                  `Logout shift does not match the mapped logout shift for login shift ${loginShiftId}`,
                );
              }

              logoutShiftId = mappedLogoutId;

              logoutShift =
                shiftMap.get(logoutShiftId) ?? null;

              if (
                !logoutShift ||
                logoutShift.shiftDirection !==
                  ShiftDirection.LOGOUT
              ) {
                throw new BadRequestException(
                  `Invalid paired logout shift for login shift ${loginShiftId}`,
                );
              }
            } else if (logoutShiftId !== null) {
              throw new BadRequestException(
                'A logout shift cannot be selected without a login shift when independent login/logout is disabled',
              );
            }
          } else {
            // -------------------------------------------------
            // INTERLOCKING ON
            // Both Login and Logout must be selected together.
            // Both may be empty for an unassigned day.
            // -------------------------------------------------

            const hasLogin = loginShiftId !== null;
            const hasLogout = logoutShiftId !== null;

            if (hasLogin !== hasLogout) {
              throw new BadRequestException(
                `Both login and logout shifts must be selected together on ${day.date} when independent login/logout is enabled`,
              );
            }

            if (logoutShiftId !== null) {
              logoutShift =
                shiftMap.get(logoutShiftId) ?? null;

              if (!logoutShift) {
                throw new BadRequestException(
                  `Invalid or inactive logout shift ${logoutShiftId} for campus ${campusId}`,
                );
              }

              if (
                logoutShift.shiftDirection !==
                  ShiftDirection.LOGOUT
              ) {
                throw new BadRequestException(
                  `Shift ${logoutShiftId} must be a LOGOUT shift`,
                );
              }
            }
          }

          // ---------------------------------------------------
          // Validate Login/Logout time combination.
          // ---------------------------------------------------

          if (loginShift && logoutShift) {
            if (
              loginShift.cabTime === logoutShift.cabTime
            ) {
              throw new BadRequestException(
                `Login and logout times cannot be identical on ${day.date}`,
              );
            }

            logoutDate =
              logoutShift.cabTime < loginShift.cabTime
                ? this.addDays(day.date, 1)
                : day.date;
          }

          // ---------------------------------------------------
          // Update existing record or create a new record.
          // ---------------------------------------------------

          if (existingRecord) {
            if (
              existingRecord.project.id !== projectId ||
              existingRecord.campus.id !== campusId
            ) {
              throw new ConflictException(
                `Employee ${employee.employeeId} already has a schedule for ${day.date} under another project`,
              );
            }

            existingRecord.dayType = dayType;
            existingRecord.loginShift = loginShift;
            existingRecord.logoutShift = logoutShift;
            existingRecord.logoutDate = logoutDate;
            existingRecord.updated_by = String(userId);

            finalRecords.push(existingRecord);
          } else {
            finalRecords.push(
              teamScheduleRepository.create({
                campus: { id: campusId } as any,
                project: { id: projectId } as any,
                employee: {
                  id: employee.employeeId,
                } as any,
                scheduleDate: day.date,
                dayType,
                loginShift,
                logoutShift,
                logoutDate,
                created_by: String(userId),
              }),
            );
          }

          savedEmployeeIds.add(employee.employeeId);
        }
      }

      // -------------------------------------------------------
      // 9. Save all records atomically.
      // -------------------------------------------------------

      const savedRecords = finalRecords.length
        ? await teamScheduleRepository.save(finalRecords)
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