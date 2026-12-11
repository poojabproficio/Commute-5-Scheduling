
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

import { Employee } from '../Employee/entities/employee.entity.js';
import { BulkAssignTeamScheduleDto } from './dto/bulk-assign-team-schedule.dto.js';
import { UpdateTeamScheduleAssignmentDto } from './dto/update-team-schedule-assignment.dto.js';
import { UserEmployeeMapping } from './entities/user-employee-mapping.entity.js';
import { ProjectEmployeeMapping } from './entities/project-employee-mapping.entity.js';
import { ProjectEmployeeMappingType } from './enums/project-employee-mapping-type.enum.js';
import { User } from '../user/entities/user.entity.js';

import {
  Shift,
  ShiftDirection,
} from '../Shift/entities/shift.entity.js';

import { Schedule } from '../scheduling/entities/scheduling.entity.js';

import { EmployeeSchedule } from '../schedule-viewer/entities/employee-schedule.entity.js';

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

    @InjectRepository(User)
    private readonly userRepository: Repository<User>,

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
  // SHIFT DATETIME HELPERS
  // =========================================================

 private normalizeTime(
  time: string | Date | null | undefined,
  label: string,
): string {
  if (time === null || time === undefined || time === '') {
    throw new BadRequestException(
      `The selected ${label} does not have a time configured.`,
    );
  }

  if (time instanceof Date) {
    if (Number.isNaN(time.getTime())) {
      throw new BadRequestException(
        `Invalid ${label}. Please provide a valid time.`,
      );
    }

    const hours = String(time.getHours()).padStart(2, '0');
    const minutes = String(time.getMinutes()).padStart(2, '0');
    const seconds = String(time.getSeconds()).padStart(2, '0');

    return `${hours}:${minutes}:${seconds}`;
  }

  const match = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(time);

  if (!match) {
    throw new BadRequestException(
      `Invalid ${label}. Expected HH:mm or HH:mm:ss format.`,
    );
  }

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = Number(match[3] ?? 0);

  if (hours > 23 || minutes > 59 || seconds > 59) {
    throw new BadRequestException(
      `Invalid ${label}. Please provide a valid time.`,
    );
  }

  return `${match[1]}:${match[2]}:${String(seconds).padStart(2, '0')}`;
}

  private createShiftDateTime(
    date: string,
    time: string | null | undefined,
  ): Date {
    const normalizedTime = this.normalizeTime(
      time,
      'shift time',
    );

    return new Date(
      `${date}T${normalizedTime}.000Z`,
    );
  }

  private getTimeFromDateTime(
    value: Date | null | undefined,
  ): string | null {
    if (!value) {
      return null;
    }

    const date =
      value instanceof Date
        ? value
        : new Date(value as unknown as string);

    if (Number.isNaN(date.getTime())) {
      return null;
    }

    return [
      String(date.getUTCHours()).padStart(2, '0'),
      String(date.getUTCMinutes()).padStart(2, '0'),
      String(date.getUTCSeconds()).padStart(2, '0'),
    ].join(':');
  }

  private getLogoutDate(
    scheduleDate: string,
    loginShift: Shift | null,
    logoutShift: Shift | null,
  ): string | null {
    if (!loginShift || !logoutShift) {
      return null;
    }

    const loginTime = this.normalizeTime(
      loginShift.loginTime,
      'login shift time',
    );

    const logoutTime = this.normalizeTime(
      logoutShift.logoutTime,
      'logout shift time',
    );

    if (loginTime === logoutTime) {
      throw new BadRequestException(
        'Login and logout times cannot be identical.',
      );
    }

    return logoutTime < loginTime
      ? this.addDays(scheduleDate, 1)
      : scheduleDate;
  }

  private getScheduleDate(record: EmployeeSchedule): string {
    const raw = record.scheduleDate as unknown;

    if (raw instanceof Date) {
      return raw.toISOString().slice(0, 10);
    }

    if (typeof raw === 'string' && raw.length >= 10) {
      return raw.slice(0, 10);
    }

    throw new BadRequestException(
      'Unable to determine schedule date.',
    );
  }

  private getLogoutDateFromRecord(
    record: EmployeeSchedule,
  ): string | null {
    if (!record.logoutShiftDatetime) {
      return null;
    }

    const value =
      record.logoutShiftDatetime instanceof Date
        ? record.logoutShiftDatetime
        : new Date(
            record.logoutShiftDatetime as unknown as string,
          );

    return Number.isNaN(value.getTime())
      ? null
      : value.toISOString().slice(0, 10);
  }

  /**
   * Resolves a Shift record from its stored datetime.
   * No shift ID is stored in employee_schedule.
   */
  private findShiftFromDateTime(
    shifts: Shift[],
    value: Date | null | undefined,
    direction: ShiftDirection,
  ): Shift | null {
    const storedTime = this.getTimeFromDateTime(value);

    if (!storedTime) {
      return null;
    }

    return (
      shifts.find((shift) => {
        if (shift.shiftDirection !== direction) {
          return false;
        }

        const shiftTime =
          direction === ShiftDirection.LOGIN
            ? shift.loginTime
            : shift.logoutTime;

        if (!shiftTime) {
          return false;
        }

        return (
          this.normalizeTime(shiftTime, 'shift time') ===
          storedTime
        );
      }) ?? null
    );
  }

  // =========================================================
  // AUDIT HELPERS
  // =========================================================

  private async getAuditEmployeeLabel(
    principal: TeamSchedulingPrincipal,
  ): Promise<string> {
    const employeeId = await this.getAuthenticatedEmployeeId(
      principal,
    );

    const employee = await this.dataSource
      .getRepository(Employee)
      .findOne({
        where: {
          id: employeeId,
          deleted_at: IsNull(),
        },
      });

    if (!employee) {
      throw new NotFoundException(
        'The authenticated employee could not be found for audit information',
      );
    }

    return employee.employeeId;
  }

  private syncLogoutDatetime(
    record: EmployeeSchedule,
    scheduleDate: string,
  ): void {
    const logoutTime = this.getTimeFromDateTime(
      record.logoutShiftDatetime,
    );

    if (!logoutTime) {
      record.logoutShiftDatetime = null;
      return;
    }

    const loginTime = this.getTimeFromDateTime(
      record.loginShiftDatetime,
    );

    let logoutDate = scheduleDate;

    if (loginTime) {
      if (loginTime === logoutTime) {
        throw new BadRequestException(
          'Login and logout times cannot be identical.',
        );
      }

      if (logoutTime < loginTime) {
        logoutDate = this.addDays(scheduleDate, 1);
      }
    }

    record.logoutShiftDatetime = this.createShiftDateTime(
      logoutDate,
      logoutTime,
    );
  }

  private applyScheduleMetadata(
    record: EmployeeSchedule,
    actorLabel: string,
    scheduleDate: string,
    loginShift: Shift | null,
    logoutShift: Shift | null,
  ): void {
    const now = new Date();

    record.scheduleDate = scheduleDate;

    record.loginShiftDatetime = loginShift
      ? this.createShiftDateTime(
          scheduleDate,
          loginShift.loginTime,
        )
      : null;

    record.logoutShiftDatetime = logoutShift
      ? this.createShiftDateTime(
          scheduleDate,
          logoutShift.logoutTime,
        )
      : null;

    this.syncLogoutDatetime(record, scheduleDate);

    record.loginUpdatedAt = now;
    record.loginUpdatedBy = actorLabel;

    record.logoutUpdatedAt = now;
    record.logoutUpdatedBy = actorLabel;
  }

  private softDeleteSchedule(
    record: EmployeeSchedule,
  ): void {
    record.deletedAt = new Date();
  }

  // =========================================================
  // RESOLVE PAIRED LOGOUT USING CAMPUS-WIDE TIME MAPPING
  // =========================================================

  private async resolvePairedLogout(
    campusId: number,
    loginShift: Shift,
    shiftRepository: Repository<Shift>,
    pairMappingRepository: Repository<PairShiftMapping>,
  ): Promise<Shift> {
    const loginShiftTime = this.normalizeTime(
      loginShift.loginTime,
      'login shift time',
    );

    const pairMapping = await pairMappingRepository
      .createQueryBuilder('mapping')
      .where('mapping.campus_id = :campusId', { campusId })
      .andWhere(
        'CONVERT(VARCHAR(8), mapping.login_shift_time, 108) = :loginShiftTime',
        { loginShiftTime },
      )
      .andWhere('mapping.deleted_at IS NULL')
      .getOne();

    if (!pairMapping) {
      throw new BadRequestException(
        `No active logout mapping found for login shift time ${loginShiftTime}`,
      );
    }

    const mappedLogoutTime = this.normalizeTime(
      pairMapping.correspondingLogoutShiftTime,
      'mapped logout shift time',
    );

    const logoutShifts = await shiftRepository.find({
      where: {
        campus: { id: campusId },
        shiftDirection: ShiftDirection.LOGOUT,
        deleted_at: IsNull(),
      },
    });

    const mappedLogout = logoutShifts.find(
      (shift) =>
        this.normalizeTime(
          shift.logoutTime,
          'logout shift time',
        ) === mappedLogoutTime,
    );

    if (!mappedLogout) {
      throw new BadRequestException(
        `No active LOGOUT shift matches the mapped time ${mappedLogoutTime}`,
      );
    }

    return mappedLogout;
  }

  // =========================================================
  // RESOLVE AUTHENTICATED EMPLOYEE
  // =========================================================

  private async getAuthenticatedEmployeeId(
    principal: TeamSchedulingPrincipal,
  ): Promise<number> {
    if (principal.accountType === 'EMPLOYEE') {
      const employee = await this.dataSource
        .getRepository(Employee)
        .findOne({
          where: {
            id: principal.sub,
            campus: { id: principal.campusId },
            deleted_at: IsNull(),
          },
        });

      if (!employee) {
        throw new NotFoundException(
          'Authenticated employee not found in this campus.',
        );
      }

      return employee.id;
    }

    const user = await this.userRepository.findOne({
      where: {
        id: principal.sub,
        campus: { id: principal.campusId },
        isActive: true,
        deleted_at: IsNull(),
      },
    });

    if (!user) {
      throw new NotFoundException(
        'Authenticated User not found or inactive.',
      );
    }

    if (!user.email?.trim()) {
      throw new BadRequestException(
        'Authenticated User email is missing.',
      );
    }

    const employees = await this.dataSource
      .getRepository(Employee)
      .find({
        where: {
          email: user.email.trim(),
          campus: { id: principal.campusId },
          deleted_at: IsNull(),
        },
      });

    if (employees.length === 0) {
      throw new NotFoundException(
        'No employee matches the authenticated User email and campus.',
      );
    }

    if (employees.length > 1) {
      throw new ConflictException(
        'Multiple employees match the authenticated User email and campus.',
      );
    }

    return employees[0].id;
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
            deletedAt: IsNull(),
          },
        })
      : [];

    const shiftPairs: {
      loginShift: {
        id: number;
        shiftName: string;
        cabTime: string;
      };
      logoutShift: {
        id: number;
        shiftName: string;
        cabTime: string;
      };
    }[] = [];

    for (const mapping of pairMappings) {
      const mappedLoginTime = this.normalizeTime(
        mapping.loginShiftTime,
        'mapped login time',
      );

      const mappedLogoutTime = this.normalizeTime(
        mapping.correspondingLogoutShiftTime,
        'mapped logout time',
      );

      const matchingLogins = loginShifts.filter(
        (shift) =>
          this.normalizeTime(
            shift.loginTime,
            'login shift time',
          ) === mappedLoginTime,
      );

      const matchingLogouts = logoutShifts.filter(
        (shift) =>
          this.normalizeTime(
            shift.logoutTime,
            'logout shift time',
          ) === mappedLogoutTime,
      );

      for (const loginShift of matchingLogins) {
        for (const logoutShift of matchingLogouts) {
          shiftPairs.push({
            loginShift: {
              id: loginShift.id,
              shiftName: loginShift.shiftName ?? '',
              cabTime: loginShift.loginTime ?? '',
            },
            logoutShift: {
              id: logoutShift.id,
              shiftName: logoutShift.shiftName ?? '',
              cabTime: logoutShift.logoutTime ?? '',
            },
          });
        }
      }
    }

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

    const filteredEmployees =
      filters.search || filters.employeeCode
        ? allEmployees.filter((employee) => {
            const nameMatches =
              !filters.search ||
              employee.employeeName
                .toLowerCase()
                .includes(filters.search.toLowerCase());

            const codeMatches =
              !filters.employeeCode ||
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

    // Project membership is obtained from ProjectEmployeeMapping.
    // employee_schedule no longer has a project relation.
    const savedSchedules = allEmployeeIds.length
      ? await this.employeeScheduleRepository.find({
          where: {
            campus: { id: campusId },
            employee: { id: In(allEmployeeIds) },
            scheduleDate: Between(startDate, weekEndDate),
            deletedAt: IsNull(),
          },
          relations: {
            employee: true,
          },
        })
      : [];

    // Load shifts once for resolving response metadata.
    const activeShifts = await this.dataSource
      .getRepository(Shift)
      .find({
        where: {
          campus: { id: campusId },
          deleted_at: IsNull(),
        },
      });

    const savedScheduleMap = new Map(
      savedSchedules.map((item) => [
        `${item.employee.id}_${this.getScheduleDate(item)}`,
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

        const loginShift = savedSchedule
          ? this.findShiftFromDateTime(
              activeShifts,
              savedSchedule.loginShiftDatetime,
              ShiftDirection.LOGIN,
            )
          : null;

        const logoutShift = savedSchedule
          ? this.findShiftFromDateTime(
              activeShifts,
              savedSchedule.logoutShiftDatetime,
              ShiftDirection.LOGOUT,
            )
          : null;

        return {
          date,
          dayName: weekdays[weekday],
          dayType,
          holidayName: holiday?.name ?? null,
          isSchedulingBlocked: blocked,
          isWithinAdvanceLimit:
            date >= today && date <= maxAdvanceDate,
          savedScheduleId: savedSchedule?.id ?? null,

          loginShift: loginShift
            ? {
                id: loginShift.id,
                shiftName: loginShift.shiftName ?? '',
                cabTime: loginShift.loginTime ?? '',
              }
            : null,

          logoutShift: logoutShift
            ? {
                id: logoutShift.id,
                shiftName: logoutShift.shiftName ?? '',
                cabTime: logoutShift.logoutTime ?? '',
              }
            : null,

          logoutDate: savedSchedule
            ? this.getLogoutDateFromRecord(savedSchedule)
            : null,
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
      const scheduleDate = this.getScheduleDate(record);

      const weekday = new Date(
        `${scheduleDate}T00:00:00.000Z`,
      ).getUTCDay();

      const dayType = this.getScheduleDayType(
        scheduleDate,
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

      const resolvedShifts = [
        this.findShiftFromDateTime(
          activeShifts,
          record.loginShiftDatetime,
          ShiftDirection.LOGIN,
        ),
        this.findShiftFromDateTime(
          activeShifts,
          record.logoutShiftDatetime,
          ShiftDirection.LOGOUT,
        ),
      ];

      for (const shift of resolvedShifts) {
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

    const actorLabel = await this.getAuditEmployeeLabel(
      principal,
    );

    return this.dataSource.transaction(async (manager) => {
      const employeeScheduleRepository =
        manager.getRepository(EmployeeSchedule);

      const shiftRepository = manager.getRepository(Shift);

      const pairMappingRepository =
        manager.getRepository(PairShiftMapping);

      // No project or shift relations are loaded from employee_schedule.
      const existingRecords =
        await employeeScheduleRepository.find({
          where: {
            employee: { id: In(dto.employeeIds) },
            campus: { id: campusId },
            scheduleDate: dto.date,
            deletedAt: IsNull(),
          },
          relations: {
            employee: true,
            campus: true,
          },
        });

      const existingRecordMap = new Map(
        existingRecords.map((record) => [
          record.employee.id,
          record,
        ]),
      );

      // -------------------------------------------------------
      // CLEAR
      // -------------------------------------------------------

      if (dto.action === 'CLEAR') {
        const scope = schedule.interlockLoginLogout
          ? (dto.clearScope ?? 'BOTH')
          : 'BOTH';

        const now = new Date();
        const recordsToUpdate: EmployeeSchedule[] = [];

        for (const employeeId of dto.employeeIds) {
          const record = existingRecordMap.get(employeeId);

          if (!record) {
            continue;
          }

          if (scope !== 'LOGOUT') {
            record.loginShiftDatetime = null;
            record.loginUpdatedAt = now;
            record.loginUpdatedBy = actorLabel;
          }

          if (scope !== 'LOGIN') {
            record.logoutShiftDatetime = null;
            record.logoutUpdatedAt = now;
            record.logoutUpdatedBy = actorLabel;
          }

          this.syncLogoutDatetime(record, dto.date);

          if (
            !record.loginShiftDatetime &&
            !record.logoutShiftDatetime
          ) {
            this.softDeleteSchedule(record);
          }

          recordsToUpdate.push(record);
        }

        const clearedRecords = recordsToUpdate.length
          ? await employeeScheduleRepository.save(recordsToUpdate)
          : [];

        return {
          message: 'Assignments cleared successfully',
          action: 'CLEAR',
          clearScope: scope,
          projectId,
          date: dto.date,
          employeesSubmitted: dto.employeeIds.length,
          employeesUpdated: clearedRecords.length,
          dailyRecordsSaved: clearedRecords.length,
        };
      }

      // -------------------------------------------------------
      // ASSIGN VALIDATION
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
      // INTERLOCK VALIDATION
      // -------------------------------------------------------

      let loginShift: Shift | null = null;
      let logoutShift: Shift | null = null;

      if (schedule.interlockLoginLogout) {
        if (
          dto.loginShiftId == null &&
          dto.logoutShiftId == null
        ) {
          throw new BadRequestException(
            'Provide a login shift, a logout shift, or both',
          );
        }

        const requestedIds = [
          dto.loginShiftId,
          dto.logoutShiftId,
        ].filter((id): id is number => id != null);

        const shifts = await shiftRepository.find({
          where: {
            id: In(requestedIds),
            campus: { id: campusId },
            deleted_at: IsNull(),
          },
        });

        const shiftMap = new Map(
          shifts.map((shift) => [shift.id, shift]),
        );

        if (dto.loginShiftId != null) {
          loginShift = shiftMap.get(dto.loginShiftId) ?? null;

          if (
            !loginShift ||
            loginShift.shiftDirection !== ShiftDirection.LOGIN
          ) {
            throw new BadRequestException(
              `Invalid LOGIN shift ${dto.loginShiftId}`,
            );
          }
        }

        if (dto.logoutShiftId != null) {
          logoutShift = shiftMap.get(dto.logoutShiftId) ?? null;

          if (
            !logoutShift ||
            logoutShift.shiftDirection !== ShiftDirection.LOGOUT
          ) {
            throw new BadRequestException(
              `Invalid LOGOUT shift ${dto.logoutShiftId}`,
            );
          }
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

      // -------------------------------------------------------
      // SAVE DATETIMES ONLY
      // -------------------------------------------------------

      const now = new Date();
      const recordsToSave: EmployeeSchedule[] = [];

      for (const employeeId of dto.employeeIds) {
        let record = existingRecordMap.get(employeeId);

        if (!record) {
          record = employeeScheduleRepository.create({
            campus: { id: campusId } as any,
            employee: { id: employeeId } as any,
            createdBy: actorLabel,
          });
        }

        record.campus = { id: campusId } as any;
        record.employee = { id: employeeId } as any;
        record.scheduleDate = dto.date;
        record.deletedAt = null;

        if (loginShift) {
          record.loginShiftDatetime = this.createShiftDateTime(
            dto.date,
            loginShift.loginTime,
          );

          record.loginUpdatedAt = now;
          record.loginUpdatedBy = actorLabel;
        }

        if (logoutShift) {
          record.logoutShiftDatetime = this.createShiftDateTime(
            dto.date,
            logoutShift.logoutTime,
          );

          record.logoutUpdatedAt = now;
          record.logoutUpdatedBy = actorLabel;
        }

        this.syncLogoutDatetime(record, dto.date);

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
        loginShiftId: loginShift?.id ?? null,
        logoutShiftId: logoutShift?.id ?? null,
        logoutDate: savedRecords[0]
          ? this.getLogoutDateFromRecord(savedRecords[0])
          : null,
      };
    });
  }

  // =========================================================
  // UPDATE ONE EMPLOYEE'S ASSIGNMENT (PATCH)
  // =========================================================

  async updateTeamScheduleAssignment(
    principal: TeamSchedulingPrincipal,
    projectId: number,
    employeeId: number,
    dto: UpdateTeamScheduleAssignmentDto,
  ) {
    this.validateDate(dto.date, 'date');

    if (dto.loginShiftId == null && dto.logoutShiftId == null) {
      throw new BadRequestException(
        'Provide a login shift, a logout shift, or both',
      );
    }

    await this.verifyManagerAccess(principal, projectId);

    const existing = await this.employeeScheduleRepository.findOne({
      where: {
        employee: { id: employeeId },
        campus: { id: principal.campusId },
        scheduleDate: dto.date,
        deletedAt: IsNull(),
      },
    });

    if (!existing) {
      throw new NotFoundException(
        `No assignment found for employee ${employeeId} on ${dto.date}`,
      );
    }

    // bulkAssignTeamSchedule validates project membership.
    return this.bulkAssignTeamSchedule(principal, projectId, {
      date: dto.date,
      employeeIds: [employeeId],
      action: 'ASSIGN',
      loginShiftId: dto.loginShiftId,
      logoutShiftId: dto.logoutShiftId,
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

    const actorLabel = await this.getAuditEmployeeLabel(
      principal,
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
            campus: { id: campusId },
            scheduleDate: Between(
              dto.weekStartDate,
              weekEndDate,
            ),
            deletedAt: IsNull(),
          },
          relations: {
            employee: true,
            campus: true,
          },
        });

      const existingRecordMap = new Map(
        existingRecords.map((record) => [
          `${record.employee.id}_${this.getScheduleDate(record)}`,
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

      const pairMappingMap = new Map<
        string,
        PairShiftMapping
      >();

      if (
        !schedule.interlockLoginLogout &&
        requestedShiftIds.length
      ) {
        const pairMappings =
          await pairMappingRepository.find({
            where: {
              campus: { id: campusId },
              deletedAt: IsNull(),
            },
          });

        for (const mapping of pairMappings) {
          pairMappingMap.set(
            this.normalizeTime(
              mapping.loginShiftTime,
              'mapped login time',
            ),
            mapping,
          );
        }

        const activeLogoutShifts =
          await shiftRepository.find({
            where: {
              campus: { id: campusId },
              shiftDirection: ShiftDirection.LOGOUT,
              deleted_at: IsNull(),
            },
          });

        for (const shift of activeLogoutShifts) {
          shiftMap.set(shift.id, shift);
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

          // ---------------------------------------------------
          // PAST-DATE PROTECTION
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

            const oldLoginTime = this.getTimeFromDateTime(
              existingRecord.loginShiftDatetime,
            );

            const oldLogoutTime = this.getTimeFromDateTime(
              existingRecord.logoutShiftDatetime,
            );

            const requestedLoginShift =
              loginShiftId !== null
                ? shiftMap.get(loginShiftId) ?? null
                : null;

            const requestedLogoutShift =
              logoutShiftId !== null
                ? shiftMap.get(logoutShiftId) ?? null
                : null;

            const requestedLoginTime = requestedLoginShift
              ? this.normalizeTime(
                  requestedLoginShift.loginTime,
                  'login shift time',
                )
              : null;

            const requestedLogoutTime = requestedLogoutShift
              ? this.normalizeTime(
                  requestedLogoutShift.logoutTime,
                  'logout shift time',
                )
              : null;

            const unchanged =
              oldLoginTime === requestedLoginTime &&
              oldLogoutTime === requestedLogoutTime;

            if (!unchanged) {
              throw new BadRequestException(
                `Past schedule for ${day.date} cannot be modified`,
              );
            }

            skippedPastRecords++;
            continue;
          }

          // ---------------------------------------------------
          // EMPTY DAY
          // ---------------------------------------------------

          const hasAnySubmittedShift =
            loginShiftId !== null ||
            logoutShiftId !== null;

          if (!hasAnySubmittedShift) {
            if (existingRecord) {
              this.softDeleteSchedule(existingRecord);
              recordsToDelete.push(existingRecord);
            }

            continue;
          }

          // ---------------------------------------------------
          // VALIDATE DATE RESTRICTIONS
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
          // VALIDATE LOGIN SHIFT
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
          // PAIRED MODE
          // ---------------------------------------------------

          if (!schedule.interlockLoginLogout) {
            if (loginShiftId === null) {
              throw new BadRequestException(
                `A logout shift cannot be selected without a login shift on ${day.date}`,
              );
            }

            if (!loginShift) {
              throw new BadRequestException(
                `Invalid LOGIN shift ${loginShiftId}`,
              );
            }

            const loginTime = this.normalizeTime(
              loginShift.loginTime,
              'login shift time',
            );

            const pairMapping = pairMappingMap.get(loginTime);

            if (!pairMapping) {
              throw new BadRequestException(
                `No logout shift mapping found for login shift ${loginShiftId}`,
              );
            }

            const mappedLogoutTime = this.normalizeTime(
              pairMapping.correspondingLogoutShiftTime,
              'mapped logout time',
            );

            const matchingLogout = Array.from(
              shiftMap.values(),
            ).find(
              (shift) =>
                shift.shiftDirection === ShiftDirection.LOGOUT &&
                this.normalizeTime(
                  shift.logoutTime,
                  'logout shift time',
                ) === mappedLogoutTime,
            );

            if (!matchingLogout) {
              throw new BadRequestException(
                `No active LOGOUT shift matches mapped time ${mappedLogoutTime}`,
              );
            }

            if (
              logoutShiftId !== null &&
              logoutShiftId !== matchingLogout.id
            ) {
              throw new BadRequestException(
                `Logout shift does not match the configured mapping for login shift ${loginShiftId}`,
              );
            }

            logoutShiftId = matchingLogout.id;
            logoutShift = matchingLogout;
          } else if (logoutShiftId !== null) {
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

          if (!loginShift && !logoutShift) {
            throw new BadRequestException(
              `No valid shift could be resolved for ${day.date}`,
            );
          }

          // ---------------------------------------------------
          // CREATE OR UPDATE EMPLOYEE SCHEDULE
          // ---------------------------------------------------

          let record = existingRecord;

          if (!record) {
            record = employeeScheduleRepository.create({
              campus: { id: campusId } as any,
              employee: {
                id: employee.employeeId,
              } as any,
              createdBy: actorLabel,
            });
          }

          record.campus = { id: campusId } as any;
          record.employee = {
            id: employee.employeeId,
          } as any;

          record.deletedAt = null;

          this.applyScheduleMetadata(
            record,
            actorLabel,
            day.date,
            loginShift,
            logoutShift,
          );

          recordsToSave.push(record);
          savedEmployeeIds.add(employee.employeeId);
        }
      }

      // -------------------------------------------------------
      // SAVE ALL CHANGES
      // -------------------------------------------------------

      if (recordsToDelete.length) {
        await employeeScheduleRepository.save(
          recordsToDelete,
        );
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
