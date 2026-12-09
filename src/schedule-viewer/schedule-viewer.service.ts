
import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';

import {
  Repository,
  Between,
  IsNull,
  And,
  MoreThanOrEqual,
  LessThan,
} from 'typeorm';

import { Employee } from '../Employee/entities/employee.entity.js';
import { Shift, ShiftDirection } from '../Shift/entities/shift.entity.js';
import { Schedule } from '../scheduling/entities/scheduling.entity.js';
import { Holiday } from '../holiday/entities/holiday.entity/holiday.entity.js';
import { Project } from '../team-scheduling/entities/project.entity.js';
import { ProjectEmployeeMapping } from '../team-scheduling/entities/project-employee-mapping.entity.js';

import { CreateShiftPairDto } from './dto/create-shift-pair.dto.js';
import { UpdateShiftPairDto } from './dto/update-shift-pair.dto.js';
import { EmployeeSchedule } from './entities/employee-schedule.entity.js';
import { PairShiftMapping } from './entities/pair-shift-mapping.entity.js';
import { CreateEmployeeScheduleDto } from './dto/create-employee-schedule.dto.js';
import { UpdateEmployeeScheduleDto } from './dto/update-employee-schedule.dto.js';

@Injectable()
export class ScheduleViewerService {
  constructor(
    @InjectRepository(Employee)
    private readonly employeeRepository: Repository<Employee>,

    @InjectRepository(Shift)
    private readonly shiftRepository: Repository<Shift>,

    @InjectRepository(EmployeeSchedule)
    private readonly employeeScheduleRepository: Repository<EmployeeSchedule>,

    @InjectRepository(Schedule)
    private readonly scheduleRepository: Repository<Schedule>,

    @InjectRepository(PairShiftMapping)
    private readonly pairShiftMappingRepository: Repository<PairShiftMapping>,

    @InjectRepository(Holiday)
    private readonly holidayRepository: Repository<Holiday>,

    @InjectRepository(ProjectEmployeeMapping)
    private readonly projectEmployeeMappingRepository: Repository<ProjectEmployeeMapping>,
  ) {}

  // =====================================================
  // COMMON DATE AND TIME HELPERS
  // =====================================================

  private getTodayDate(): string {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date());

    const year = parts.find((part) => part.type === 'year')?.value;
    const month = parts.find((part) => part.type === 'month')?.value;
    const day = parts.find((part) => part.type === 'day')?.value;

    return `${year}-${month}-${day}`;
  }

  private validateDateFormat(date: string): void {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      throw new BadRequestException(
        'Date must be in YYYY-MM-DD format.',
      );
    }

    const parsedDate = new Date(`${date}T00:00:00.000Z`);

    if (
      Number.isNaN(parsedDate.getTime()) ||
      parsedDate.toISOString().slice(0, 10) !== date
    ) {
      throw new BadRequestException(
        'Date is not a valid calendar date.',
      );
    }
  }

  private normalizeTime(
    time: string | null | undefined,
    label: string,
  ): string {
    if (!time) {
      throw new BadRequestException(
        `The selected ${label} does not have a time configured.`,
      );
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

  private timeToMinutes(time: string): number {
    const normalized = this.normalizeTime(time, 'shift time');
    const [hours, minutes] = normalized.split(':').map(Number);

    return hours * 60 + minutes;
  }

  private createShiftDateTime(
    date: string,
    time: string | null | undefined,
  ): Date {
    this.validateDateFormat(date);

    const normalizedTime = this.normalizeTime(time, 'shift time');

    const [year, month, day] = date.split('-').map(Number);
    const [hours, minutes, seconds] = normalizedTime
      .split(':')
      .map(Number);

    return new Date(
      Date.UTC(
        year,
        month - 1,
        day,
        hours,
        minutes,
        seconds,
      ),
    );
  }

  private getDateFromShiftDateTime(value: Date): string {
    const date = new Date(value);

    const year = date.getUTCFullYear();
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = String(date.getUTCDate()).padStart(2, '0');

    return `${year}-${month}-${day}`;
  }

  // =====================================================
  // AUDIT HELPER
  // =====================================================

  /**
   * Returns the authenticated employee code.
   *
   * All employee_schedule audit fields store employee codes:
   * created_by
   * login_updated_by
   * logout_updated_by
   */
  private async getActorEmployeeCode(
    user: { sub: number; campusId: number },
  ): Promise<string> {
    const employee = await this.employeeRepository.findOne({
      where: {
        id: user.sub,
        campus: { id: user.campusId },
        deleted_at: IsNull(),
      },
    });

    if (!employee) {
      throw new BadRequestException(
        'Unable to identify the authenticated employee for audit information.',
      );
    }

    if (!employee.employeeId) {
      throw new BadRequestException(
        'The authenticated employee does not have an employee code.',
      );
    }

    return employee.employeeId;
  }

  private getLogoutShiftDate(
    loginDate: string,
    loginShift: Shift,
    logoutShift: Shift | null,
  ): string | null {
    if (!logoutShift) {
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

    const loginMinutes = this.timeToMinutes(loginTime);
    const logoutMinutes = this.timeToMinutes(logoutTime);

    if (loginMinutes === logoutMinutes) {
      throw new BadRequestException(
        'Login and logout shifts cannot have the same time.',
      );
    }

    if (logoutMinutes < loginMinutes) {
      const date = new Date(`${loginDate}T00:00:00.000Z`);
      date.setUTCDate(date.getUTCDate() + 1);

      return date.toISOString().slice(0, 10);
    }

    return loginDate;
  }

  private createLogoutDateTime(
    loginDate: string,
    loginShift: Shift,
    logoutShift: Shift | null,
  ): Date | null {
    if (!logoutShift) {
      return null;
    }

    const logoutDate = this.getLogoutShiftDate(
      loginDate,
      loginShift,
      logoutShift,
    );

    if (!logoutDate) {
      return null;
    }

    return this.createShiftDateTime(
      logoutDate,
      logoutShift.logoutTime,
    );
  }

  private getDateTimeRange(startDate: string, endDate: string) {
    this.validateDateFormat(startDate);
    this.validateDateFormat(endDate);

    if (startDate > endDate) {
      throw new BadRequestException(
        'Start date cannot be later than end date.',
      );
    }

    const startDateTime = this.createShiftDateTime(
      startDate,
      '00:00:00',
    );

    const endExclusive = this.createShiftDateTime(
      endDate,
      '00:00:00',
    );

    endExclusive.setUTCDate(endExclusive.getUTCDate() + 1);

    return {
      startDateTime,
      endExclusive,
    };
  }

  // =====================================================
  // DATE VALIDATION
  // =====================================================

  private async validateDutyDate(
    campusId: number,
    loginDate: string,
  ): Promise<void> {
    this.validateDateFormat(loginDate);

    const policy = await this.scheduleRepository.findOne({
      where: {
        campusId,
        deleted_at: IsNull(),
      },
    });

    if (!policy) {
      throw new NotFoundException(
        'Scheduling policy not found for this campus.',
      );
    }

    const date = new Date(`${loginDate}T00:00:00.000Z`);
    const dayOfWeek = date.getUTCDay();

    const workingDays: Record<number, boolean> = {
      0: policy.worksSun,
      1: policy.worksMon,
      2: policy.worksTue,
      3: policy.worksWed,
      4: policy.worksThu,
      5: policy.worksFri,
      6: policy.worksSat,
    };

    if (!workingDays[dayOfWeek]) {
      const dayNames = [
        'Sunday',
        'Monday',
        'Tuesday',
        'Wednesday',
        'Thursday',
        'Friday',
        'Saturday',
      ];

      throw new BadRequestException(
        `Scheduling is not allowed on ${dayNames[dayOfWeek]}. This day is disabled in the campus scheduling policy.`,
      );
    }

    const today = this.getTodayDate();
    const maximumDate = new Date(`${today}T00:00:00.000Z`);

    maximumDate.setUTCDate(
      maximumDate.getUTCDate() + policy.maxAdvanceDays,
    );

    const maximumAllowedDate = maximumDate
      .toISOString()
      .slice(0, 10);

    if (loginDate > maximumAllowedDate) {
      throw new BadRequestException(
        `Scheduling is allowed only up to ${policy.maxAdvanceDays} days in advance. The maximum allowed date is ${maximumAllowedDate}.`,
      );
    }

    if (policy.blockHolidays) {
      const holiday = await this.holidayRepository.findOne({
        where: {
          campus: { id: campusId },
          date: loginDate,
          blockScheduling: true,
          deleted_at: IsNull(),
        },
      });

      if (holiday) {
        throw new BadRequestException(
          `Scheduling is not allowed on ${loginDate} because it is a blocking holiday: ${holiday.name}.`,
        );
      }
    }
  }

  // =====================================================
  // PROJECT ASSIGNMENT
  // =====================================================

  private async resolveEmployeeProject(
    employeeId: number,
    campusId: number,
    requestedProjectId?: number | null,
    existingProjectId?: number | null,
  ): Promise<Project> {
    const mappings = await this.projectEmployeeMappingRepository.find({
      where: {
        employee: { id: employeeId },
        campus: { id: campusId },
        deleted_at: IsNull(),
      },
      relations: {
        project: true,
      },
    });

    const distinctProjects = new Map<number, Project>();

    for (const mapping of mappings) {
      if (mapping.project) {
        distinctProjects.set(mapping.project.id, mapping.project);
      }
    }

    if (distinctProjects.size === 0) {
      throw new BadRequestException(
        'This employee has no active project mapping in the selected campus. Assign the employee to a project before scheduling.',
      );
    }

    let selectedProjectId: number;

    if (
      requestedProjectId !== undefined &&
      requestedProjectId !== null
    ) {
      selectedProjectId = requestedProjectId;
    } else if (
      existingProjectId !== undefined &&
      existingProjectId !== null &&
      distinctProjects.has(existingProjectId)
    ) {
      selectedProjectId = existingProjectId;
    } else if (distinctProjects.size === 1) {
      selectedProjectId = [...distinctProjects.keys()][0];
    } else {
      throw new BadRequestException(
        'This employee is assigned to multiple projects. Please select a project before saving the schedule.',
      );
    }

    const selectedProject = distinctProjects.get(selectedProjectId);

    if (!selectedProject) {
      throw new BadRequestException(
        'The selected project is not an active project mapping for this employee in the selected campus.',
      );
    }

    return selectedProject;
  }

  // =====================================================
  // SCHEDULE VIEWER
  // =====================================================

  async getViewerData(
    user: { campusId: number },
    startDate: string,
    endDate: string,
  ) {
    const campusId = user.campusId;

    const { startDateTime, endExclusive } =
      this.getDateTimeRange(startDate, endDate);

    const employees = await this.employeeRepository.find({
      where: {
        campus: { id: campusId },
        deleted_at: IsNull(),
      },
      order: {
        employeeName: 'ASC',
      },
    });

    const shifts = await this.shiftRepository.find({
      where: {
        campus: { id: campusId },
        deleted_at: IsNull(),
      },
      order: {
        loginTime: 'ASC',
      },
    });

    const schedules = await this.employeeScheduleRepository.find({
      where: {
        campus: { id: campusId },
        loginShiftDatetime: And(
          MoreThanOrEqual(startDateTime),
          LessThan(endExclusive),
        ),
        deletedAt: IsNull(),
      },
      relations: {
        campus: true,
        project: true,
        employee: true,
        loginShift: true,
        logoutShift: true,
      },
      order: {
        loginShiftDatetime: 'ASC',
      },
    });

    const policy = await this.scheduleRepository.findOne({
      where: {
        campusId,
        deleted_at: IsNull(),
      },
    });

    if (!policy) {
      throw new NotFoundException(
        'Scheduling policy not found for this campus.',
      );
    }

    const holidays = await this.holidayRepository.find({
      where: {
        campus: { id: campusId },
        date: Between(startDate, endDate),
        deleted_at: IsNull(),
      },
      order: {
        date: 'ASC',
      },
    });

    return {
      campusId,
      dateRange: {
        startDate,
        endDate,
      },
      employees,
      shifts,
      schedules,
      policy,
      holidays,
    };
  }

  // =====================================================
  // EMPLOYEE SHIFT OPTIONS
  // =====================================================

  async getEmployeeShiftOptions(
    user: { campusId: number },
    employeeId: number,
    loginShiftId?: number,
  ) {
    const campusId = user.campusId;

    const employee = await this.employeeRepository.findOne({
      where: {
        id: employeeId,
        campus: { id: campusId },
        deleted_at: IsNull(),
      },
    });

    if (!employee) {
      throw new NotFoundException(
        'Employee not found in the selected campus.',
      );
    }

    const policy = await this.scheduleRepository.findOne({
      where: {
        campusId,
        deleted_at: IsNull(),
      },
    });

    if (!policy) {
      throw new NotFoundException(
        'Scheduling policy not found for this campus.',
      );
    }

    const [loginShifts, logoutShifts] = await Promise.all([
      this.shiftRepository.find({
        where: {
          campus: { id: campusId },
          shiftDirection: ShiftDirection.LOGIN,
          deleted_at: IsNull(),
        },
        order: {
          loginTime: 'ASC',
        },
      }),

      this.shiftRepository.find({
        where: {
          campus: { id: campusId },
          shiftDirection: ShiftDirection.LOGOUT,
          deleted_at: IsNull(),
        },
        order: {
          logoutTime: 'ASC',
        },
      }),
    ]);

    if (policy.interlockLoginLogout) {
      if (loginShiftId !== undefined) {
        const selectedLoginShift = loginShifts.find(
          (shift) => shift.id === loginShiftId,
        );

        if (!selectedLoginShift) {
          throw new NotFoundException(
            'Selected login shift not found in the selected campus.',
          );
        }
      }

      return {
        interlockLoginLogout: true,
        loginShifts,
        logoutShifts,
      };
    }

    const mappings = await this.pairShiftMappingRepository.find({
      where: {
        campus: { id: campusId },
        deletedAt: IsNull(),
      },
    });

    const validPairs: {
      loginShiftId: number;
      logoutShiftId: number;
    }[] = [];

    for (const mapping of mappings) {
      const mappedLoginTime = this.normalizeTime(
        mapping.loginShiftTime,
        'mapped login time',
      );

      const mappedLogoutTime = this.normalizeTime(
        mapping.correspondingLogoutShiftTime,
        'mapped logout time',
      );

      const matchingLoginShifts = loginShifts.filter(
        (shift) =>
          this.normalizeTime(
            shift.loginTime,
            'login shift time',
          ) === mappedLoginTime,
      );

      const matchingLogoutShifts = logoutShifts.filter(
        (shift) =>
          this.normalizeTime(
            shift.logoutTime,
            'logout shift time',
          ) === mappedLogoutTime,
      );

      for (const loginShift of matchingLoginShifts) {
        for (const logoutShift of matchingLogoutShifts) {
          validPairs.push({
            loginShiftId: loginShift.id,
            logoutShiftId: logoutShift.id,
          });
        }
      }
    }

    const mappedLoginIds = new Set(
      validPairs.map((pair) => pair.loginShiftId),
    );

    const filteredLoginShifts = loginShifts.filter(
      (shift) => mappedLoginIds.has(shift.id),
    );

    if (loginShiftId !== undefined) {
      const selectedLoginShift = filteredLoginShifts.find(
        (shift) => shift.id === loginShiftId,
      );

      if (!selectedLoginShift) {
        throw new NotFoundException(
          'Selected login shift does not have an active logout mapping for this campus.',
        );
      }
    }

    return {
      interlockLoginLogout: false,
      loginShifts: filteredLoginShifts,
      logoutShifts,
      shiftPairs: validPairs,
    };
  }

  // =====================================================
  // SHIFT PAIR MAPPING
  // =====================================================

  async getShiftPairs(user: { campusId: number }) {
    const campusId = user.campusId;

    const mappings = await this.pairShiftMappingRepository.find({
      where: {
        campus: { id: campusId },
        deletedAt: IsNull(),
      },
      relations: {
        campus: true,
      },
      order: {
        loginShiftTime: 'ASC',
      },
    });

    const [loginShifts, logoutShifts] = await Promise.all([
      this.shiftRepository.find({
        where: {
          campus: { id: campusId },
          shiftDirection: ShiftDirection.LOGIN,
          deleted_at: IsNull(),
        },
      }),

      this.shiftRepository.find({
        where: {
          campus: { id: campusId },
          shiftDirection: ShiftDirection.LOGOUT,
          deleted_at: IsNull(),
        },
      }),
    ]);

    return mappings.map((mapping) => {
      const loginTime = this.normalizeTime(
        mapping.loginShiftTime,
        'mapped login time',
      );

      const logoutTime = this.normalizeTime(
        mapping.correspondingLogoutShiftTime,
        'mapped logout time',
      );

      const loginShift = loginShifts.find(
        (shift) =>
          this.normalizeTime(
            shift.loginTime,
            'login shift time',
          ) === loginTime,
      );

      const logoutShift = logoutShifts.find(
        (shift) =>
          this.normalizeTime(
            shift.logoutTime,
            'logout shift time',
          ) === logoutTime,
      );

      return {
        ...mapping,
        shift: loginShift ?? null,
        pairedShift: logoutShift ?? null,
      };
    });
  }

  async createShiftPair(
    user: { sub: number; campusId: number },
    dto: CreateShiftPairDto,
  ) {
    const campusId = user.campusId;

    const loginShift = await this.shiftRepository.findOne({
      where: {
        id: dto.shiftId,
        campus: { id: campusId },
        deleted_at: IsNull(),
      },
    });

    if (!loginShift) {
      throw new NotFoundException(
        'Login shift not found in the selected campus.',
      );
    }

    const logoutShift = await this.shiftRepository.findOne({
      where: {
        id: dto.pairedShiftId,
        campus: { id: campusId },
        deleted_at: IsNull(),
      },
    });

    if (!logoutShift) {
      throw new NotFoundException(
        'Logout shift not found in the selected campus.',
      );
    }

    if (loginShift.shiftDirection !== ShiftDirection.LOGIN) {
      throw new BadRequestException(
        'The selected shift must be a LOGIN shift.',
      );
    }

    if (logoutShift.shiftDirection !== ShiftDirection.LOGOUT) {
      throw new BadRequestException(
        'The paired shift must be a LOGOUT shift.',
      );
    }

    const loginShiftTime = this.normalizeTime(
      loginShift.loginTime,
      'login shift time',
    );

    const logoutShiftTime = this.normalizeTime(
      logoutShift.logoutTime,
      'logout shift time',
    );

    const existingMapping =
      await this.pairShiftMappingRepository.findOne({
        where: {
          campus: { id: campusId },
          loginShiftTime,
          deletedAt: IsNull(),
        },
      });

    if (existingMapping) {
      throw new ConflictException(
        'A shift pairing already exists for this campus and login time.',
      );
    }

    const createdBy = await this.getActorEmployeeCode(user);

    const mapping = this.pairShiftMappingRepository.create({
      campus: { id: campusId },
      loginShiftTime,
      correspondingLogoutShiftTime: logoutShiftTime,
      createdBy,
    });

    const savedMapping =
      await this.pairShiftMappingRepository.save(mapping);

    return this.getShiftPairById(campusId, savedMapping.id);
  }

  async updateShiftPair(
    user: { sub: number; campusId: number },
    mappingId: number,
    dto: UpdateShiftPairDto,
  ) {
    const campusId = user.campusId;

    const mapping = await this.pairShiftMappingRepository.findOne({
      where: {
        id: mappingId,
        campus: { id: campusId },
        deletedAt: IsNull(),
      },
    });

    if (!mapping) {
      throw new NotFoundException(
        'Shift pairing not found in the selected campus.',
      );
    }

    const loginShift = await this.shiftRepository.findOne({
      where: {
        id: dto.shiftId,
        campus: { id: campusId },
        deleted_at: IsNull(),
      },
    });

    if (!loginShift) {
      throw new NotFoundException(
        'Login shift not found in the selected campus.',
      );
    }

    if (loginShift.shiftDirection !== ShiftDirection.LOGIN) {
      throw new BadRequestException(
        'The selected shift must be a LOGIN shift.',
      );
    }

    const logoutShift = await this.shiftRepository.findOne({
      where: {
        id: dto.pairedShiftId,
        campus: { id: campusId },
        deleted_at: IsNull(),
      },
    });

    if (!logoutShift) {
      throw new NotFoundException(
        'Logout shift not found in the selected campus.',
      );
    }

    if (logoutShift.shiftDirection !== ShiftDirection.LOGOUT) {
      throw new BadRequestException(
        'The paired shift must be a LOGOUT shift.',
      );
    }

    const loginShiftTime = this.normalizeTime(
      loginShift.loginTime,
      'login shift time',
    );

    const logoutShiftTime = this.normalizeTime(
      logoutShift.logoutTime,
      'logout shift time',
    );

    const existingMapping =
      await this.pairShiftMappingRepository.findOne({
        where: {
          campus: { id: campusId },
          loginShiftTime,
          deletedAt: IsNull(),
        },
      });

    if (existingMapping && existingMapping.id !== mappingId) {
      throw new ConflictException(
        'A shift pairing already exists for this campus and login time.',
      );
    }

    mapping.loginShiftTime = loginShiftTime;
    mapping.correspondingLogoutShiftTime = logoutShiftTime;

    await this.pairShiftMappingRepository.save(mapping);

    return this.getShiftPairById(campusId, mapping.id);
  }

  private async getShiftPairById(
    campusId: number,
    mappingId: number,
  ) {
    const mappings = await this.getShiftPairs({
      campusId,
    });

    return mappings.find(
      (mapping) => mapping.id === mappingId,
    ) ?? null;
  }

  async deleteShiftPair(
    user: { sub: number; campusId: number },
    mappingId: number,
  ) {
    const mapping = await this.pairShiftMappingRepository.findOne({
      where: {
        id: mappingId,
        campus: { id: user.campusId },
        deletedAt: IsNull(),
      },
    });

    if (!mapping) {
      throw new NotFoundException(
        'Shift pairing not found in the selected campus.',
      );
    }

    mapping.deletedAt = new Date();

    await this.pairShiftMappingRepository.save(mapping);

    return {
      message: 'Shift pairing deleted successfully.',
      id: mapping.id,
    };
  }

  // =====================================================
  // DUTY SHIFT VALIDATION
  // =====================================================

  private async validateDutyShifts(
    campusId: number,
    loginShiftId: number | null,
    logoutShiftId: number | null,
  ) {
    const policy = await this.scheduleRepository.findOne({
      where: {
        campusId,
        deleted_at: IsNull(),
      },
    });

    if (!policy) {
      throw new NotFoundException(
        'Scheduling policy not found for this campus.',
      );
    }

    if (!loginShiftId) {
      throw new BadRequestException(
        'A login shift is required.',
      );
    }

    const loginShift = await this.shiftRepository.findOne({
      where: {
        id: loginShiftId,
        campus: { id: campusId },
        deleted_at: IsNull(),
      },
    });

    if (!loginShift) {
      throw new NotFoundException(
        'Login shift not found in the selected campus.',
      );
    }

    if (loginShift.shiftDirection !== ShiftDirection.LOGIN) {
      throw new BadRequestException(
        'Selected shift must be a LOGIN shift.',
      );
    }

    this.normalizeTime(
      loginShift.loginTime,
      'login shift time',
    );

    let logoutShift: Shift | null = null;

    // Independent mode: ON.
    if (policy.interlockLoginLogout) {
      if (!logoutShiftId) {
        throw new BadRequestException(
          'A logout shift is required when independent login/logout scheduling is enabled.',
        );
      }

      logoutShift = await this.shiftRepository.findOne({
        where: {
          id: logoutShiftId,
          campus: { id: campusId },
          deleted_at: IsNull(),
        },
      });

      if (!logoutShift) {
        throw new NotFoundException(
          'Logout shift not found in the selected campus.',
        );
      }

      if (logoutShift.shiftDirection !== ShiftDirection.LOGOUT) {
        throw new BadRequestException(
          'Selected shift must be a LOGOUT shift.',
        );
      }

      this.normalizeTime(
        logoutShift.logoutTime,
        'logout shift time',
      );

      return {
        loginShift,
        logoutShift,
      };
    }

    // Paired mode: OFF.
    const loginShiftTime = this.normalizeTime(
      loginShift.loginTime,
      'login shift time',
    );

    const pairMapping =
      await this.pairShiftMappingRepository
        .createQueryBuilder('pairShiftMapping')
        .innerJoin('pairShiftMapping.campus', 'campus')
        .where('campus.id = :campusId', { campusId })
        .andWhere(
          'CONVERT(varchar(8), pairShiftMapping.login_shift_time, 108) = :loginShiftTime',
          { loginShiftTime },
        )
        .andWhere('pairShiftMapping.deletedAt IS NULL')
        .getOne();

    if (!pairMapping) {
      throw new BadRequestException(
        'No active logout mapping exists for the selected login shift.',
      );
    }

    const mappedLogoutTime = this.normalizeTime(
      pairMapping.correspondingLogoutShiftTime,
      'mapped logout time',
    );

    const matchingLogoutShifts = await this.shiftRepository.find({
      where: {
        campus: { id: campusId },
        shiftDirection: ShiftDirection.LOGOUT,
        deleted_at: IsNull(),
      },
    });

    const matchingLogoutShift = matchingLogoutShifts.find(
      (shift) =>
        this.normalizeTime(
          shift.logoutTime,
          'logout shift time',
        ) === mappedLogoutTime,
    );

    if (!matchingLogoutShift) {
      throw new BadRequestException(
        'The mapped logout shift is no longer active or valid.',
      );
    }

    logoutShift = matchingLogoutShift;

    if (
      logoutShiftId !== null &&
      logoutShiftId !== logoutShift.id
    ) {
      throw new BadRequestException(
        'The selected logout shift does not match the configured login/logout pairing.',
      );
    }

    return {
      loginShift,
      logoutShift,
    };
  }

  // =====================================================
  // CREATE DUTY
  // =====================================================

  async createDuty(
    user: { sub: number; campusId: number },
    dto: CreateEmployeeScheduleDto,
  ) {
    this.validateDateFormat(dto.loginDate);

    const employee = await this.employeeRepository.findOne({
      where: {
        id: dto.employeeId,
        campus: { id: user.campusId },
        deleted_at: IsNull(),
      },
    });

    if (!employee) {
      throw new NotFoundException(
        'Employee not found in the selected campus.',
      );
    }

    await this.validateDutyDate(
      user.campusId,
      dto.loginDate,
    );

    const dayStart = this.createShiftDateTime(
      dto.loginDate,
      '00:00:00',
    );

    const nextDayStart = new Date(dayStart);
    nextDayStart.setUTCDate(nextDayStart.getUTCDate() + 1);

    const existing = await this.employeeScheduleRepository.findOne({
      where: {
        employee: { id: employee.id },
        loginShiftDatetime: And(
          MoreThanOrEqual(dayStart),
          LessThan(nextDayStart),
        ),
        deletedAt: IsNull(),
      },
    });

    if (existing) {
      throw new ConflictException(
        'A duty already exists for this employee and date.',
      );
    }

    const requestedProjectId = (
      dto as CreateEmployeeScheduleDto & {
        projectId?: number;
      }
    ).projectId;

    const project = await this.resolveEmployeeProject(
      employee.id,
      user.campusId,
      requestedProjectId,
    );

    const { loginShift, logoutShift } =
      await this.validateDutyShifts(
        user.campusId,
        dto.loginShiftId ?? null,
        dto.logoutShiftId ?? null,
      );

    const now = new Date();

    // The authenticated employee code is used for all audit fields.
    const actorEmployeeCode = await this.getActorEmployeeCode(user);

    const loginShiftDatetime = this.createShiftDateTime(
      dto.loginDate,
      loginShift.loginTime,
    );

    const logoutShiftDatetime = this.createLogoutDateTime(
      dto.loginDate,
      loginShift,
      logoutShift,
    );

    const duty = this.employeeScheduleRepository.create({
      campus: { id: user.campusId },
      project,
      employee,

      loginShift,
      loginShiftDatetime,

      logoutShift,
      logoutShiftDatetime,

      createdBy: actorEmployeeCode,

      loginUpdatedAt: now,
      loginUpdatedBy: actorEmployeeCode,

      logoutUpdatedAt: logoutShift ? now : null,
      logoutUpdatedBy: logoutShift
        ? actorEmployeeCode
        : null,
    });

    const saved = await this.employeeScheduleRepository.save(duty);

    return this.employeeScheduleRepository.findOne({
      where: {
        id: saved.id,
      },
      relations: {
        campus: true,
        project: true,
        employee: true,
        loginShift: true,
        logoutShift: true,
      },
    });
  }

  // =====================================================
  // DELETE DUTY
  // =====================================================

  async deleteDuty(
    user: { sub: number; campusId: number },
    dutyId: number,
  ) {
    const duty = await this.employeeScheduleRepository.findOne({
      where: {
        id: dutyId,
        campus: { id: user.campusId },
        deletedAt: IsNull(),
      },
      relations: {
        employee: true,
        project: true,
      },
    });

    if (!duty) {
      throw new NotFoundException(
        'Duty not found in the selected campus.',
      );
    }

    duty.deletedAt = new Date();

    await this.employeeScheduleRepository.save(duty);

    return {
      message: 'Duty deleted successfully.',
      id: duty.id,
    };
  }

  // =====================================================
  // UPDATE DUTY
  // =====================================================

  async updateDuty(
    user: { sub: number; campusId: number },
    dutyId: number,
    dto: UpdateEmployeeScheduleDto,
  ) {
    const duty = await this.employeeScheduleRepository.findOne({
      where: {
        id: dutyId,
        campus: { id: user.campusId },
        deletedAt: IsNull(),
      },
      relations: {
        campus: true,
        project: true,
        employee: true,
        loginShift: true,
        logoutShift: true,
      },
    });

    if (!duty) {
      throw new NotFoundException(
        'Duty not found in the selected campus.',
      );
    }

    if (dto.loginDate !== undefined) {
      this.validateDateFormat(dto.loginDate);
    }

    const employeeId = dto.employeeId ?? duty.employee.id;

    const employee = await this.employeeRepository.findOne({
      where: {
        id: employeeId,
        campus: { id: user.campusId },
        deleted_at: IsNull(),
      },
    });

    if (!employee) {
      throw new NotFoundException(
        'Employee not found in the selected campus.',
      );
    }

    const loginDate =
      dto.loginDate ??
      this.getDateFromShiftDateTime(duty.loginShiftDatetime);

    await this.validateDutyDate(
      user.campusId,
      loginDate,
    );

    const dayStart = this.createShiftDateTime(
      loginDate,
      '00:00:00',
    );

    const nextDayStart = new Date(dayStart);
    nextDayStart.setUTCDate(nextDayStart.getUTCDate() + 1);

    const duplicate = await this.employeeScheduleRepository.findOne({
      where: {
        employee: { id: employeeId },
        loginShiftDatetime: And(
          MoreThanOrEqual(dayStart),
          LessThan(nextDayStart),
        ),
        deletedAt: IsNull(),
      },
    });

    if (duplicate && duplicate.id !== duty.id) {
      throw new ConflictException(
        'A duty already exists for this employee and date.',
      );
    }

    const loginShiftId =
      dto.loginShiftId !== undefined
        ? dto.loginShiftId
        : duty.loginShift?.id ?? null;

    const logoutShiftId =
      dto.logoutShiftId !== undefined
        ? dto.logoutShiftId
        : duty.logoutShift?.id ?? null;

    const { loginShift, logoutShift } =
      await this.validateDutyShifts(
        user.campusId,
        loginShiftId ?? null,
        logoutShiftId ?? null,
      );

    const requestedProjectId = (
      dto as UpdateEmployeeScheduleDto & {
        projectId?: number;
      }
    ).projectId;

    const employeeChanged = employeeId !== duty.employee.id;

    const project = await this.resolveEmployeeProject(
      employee.id,
      user.campusId,
      requestedProjectId,
      employeeChanged ? undefined : duty.project.id,
    );

    const loginChanged =
      dto.loginDate !== undefined ||
      dto.loginShiftId !== undefined;

    const logoutChanged =
      dto.logoutShiftId !== undefined ||
      dto.loginShiftId !== undefined ||
      dto.loginDate !== undefined;

    duty.campus = {
      id: user.campusId,
    } as EmployeeSchedule['campus'];

    duty.project = project;
    duty.employee = employee;

    duty.loginShift = loginShift;

    duty.loginShiftDatetime = this.createShiftDateTime(
      loginDate,
      loginShift.loginTime,
    );

    duty.logoutShift = logoutShift;

    duty.logoutShiftDatetime = this.createLogoutDateTime(
      loginDate,
      loginShift,
      logoutShift,
    );

    const now = new Date();

    // Resolve employee code only when an audit field needs updating.
    const actorEmployeeCode =
      loginChanged || logoutChanged
        ? await this.getActorEmployeeCode(user)
        : null;

    if (loginChanged) {
      duty.loginUpdatedAt = now;
      duty.loginUpdatedBy = actorEmployeeCode!;
    }

    if (logoutChanged) {
      duty.logoutUpdatedAt = logoutShift ? now : null;

      duty.logoutUpdatedBy = logoutShift
        ? actorEmployeeCode!
        : null;
    }

    await this.employeeScheduleRepository.save(duty);

    return this.employeeScheduleRepository.findOne({
      where: {
        id: duty.id,
      },
      relations: {
        campus: true,
        project: true,
        employee: true,
        loginShift: true,
        logoutShift: true,
      },
    });
  }
}
