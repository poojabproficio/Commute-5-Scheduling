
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
} from 'typeorm';

import { Employee } from '../Employee/entities/employee.entity.js';

import {
  Shift,
  ShiftDirection,
} from '../Shift/entities/shift.entity.js';

import { Schedule } from '../scheduling/entities/scheduling.entity.js';

import { Holiday } from '../holiday/entities/holiday.entity/holiday.entity.js';

import { Project } from '../team-scheduling/entities/project.entity.js';

import { ProjectEmployeeMapping } from '../team-scheduling/entities/project-employee-mapping.entity.js';

import { CreateShiftPairDto } from './dto/create-shift-pair.dto.js';
import { UpdateShiftPairDto } from './dto/update-shift-pair.dto.js';

import {
  EmployeeSchedule,
  ScheduleStatus,
  ScheduleSource,
} from './entities/employee-schedule.entity.js';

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

  // ==========================================
  // COMMON DATE VALIDATION HELPERS
  // ==========================================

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
        'loginDate must be in YYYY-MM-DD format.',
      );
    }

    const parsedDate = new Date(`${date}T00:00:00.000Z`);

    if (
      Number.isNaN(parsedDate.getTime()) ||
      parsedDate.toISOString().slice(0, 10) !== date
    ) {
      throw new BadRequestException(
        'loginDate is not a valid calendar date.',
      );
    }
  }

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

  // ==========================================
  // PROJECT ASSIGNMENT
  // ==========================================

  /**
   * Resolves the project for an employee using active
   * ProjectEmployeeMapping records.
   *
   * MANAGER and SPOC mappings to the same project count
   * as one distinct project.
   *
   * No Employee.projectId fallback is used.
   */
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
        distinctProjects.set(
          mapping.project.id,
          mapping.project,
        );
      }
    }

    if (distinctProjects.size === 0) {
      throw new BadRequestException(
        'This employee has no active project mapping in the selected campus. Assign the employee to a project before scheduling.',
      );
    }

    let selectedProjectId: number;

    if (requestedProjectId !== undefined && requestedProjectId !== null) {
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

  // ==========================================
  // SCHEDULE VIEWER
  // ==========================================

  async getViewerData(
    user: { campusId: number },
    startDate: string,
    endDate: string,
  ) {
    const campusId = user.campusId;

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
        scheduleDate: Between(startDate, endDate),
        deleted_at: IsNull(),
      },
      relations: {
        campus: true,
        project: true,
        employee: true,
        loginShift: true,
        logoutShift: true,
        loginUpdatedBy: true,
        logoutUpdatedBy: true,
      },
      order: {
        scheduleDate: 'ASC',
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

  // ==========================================
  // EMPLOYEE SHIFT OPTIONS
  // ==========================================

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
        deleted_at: IsNull(),
      },
      relations: {
        shift: true,
        pairedShift: true,
      },
    });

    const activeLoginIds = new Set(
      loginShifts.map((shift) => shift.id),
    );

    const activeLogoutIds = new Set(
      logoutShifts.map((shift) => shift.id),
    );

    const validMappings = mappings.filter(
      (mapping) =>
        activeLoginIds.has(mapping.shift.id) &&
        activeLogoutIds.has(mapping.pairedShift.id) &&
        mapping.shift.shiftDirection === ShiftDirection.LOGIN &&
        mapping.pairedShift.shiftDirection === ShiftDirection.LOGOUT,
    );

    const mappedLoginIds = new Set(
      validMappings.map((mapping) => mapping.shift.id),
    );

    const filteredLoginShifts = loginShifts.filter(
      (shift) => mappedLoginIds.has(shift.id),
    );

    const shiftPairs = validMappings.map((mapping) => ({
      loginShiftId: mapping.shift.id,
      logoutShiftId: mapping.pairedShift.id,
    }));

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
      shiftPairs,
    };
  }

  // ==========================================
  // SHIFT PAIR MAPPING
  // CAMPUS-WIDE CONFIGURATION
  // ==========================================

  async getShiftPairs(user: { campusId: number }) {
    return this.pairShiftMappingRepository.find({
      where: {
        campus: { id: user.campusId },
        deleted_at: IsNull(),
      },
      relations: {
        campus: true,
        shift: true,
        pairedShift: true,
      },
      order: {
        shift: {
          loginTime: 'ASC',
        },
      },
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

    const existingMapping =
      await this.pairShiftMappingRepository.findOne({
        where: {
          campus: { id: campusId },
          shift: { id: loginShift.id },
          deleted_at: IsNull(),
        },
      });

    if (existingMapping) {
      throw new ConflictException(
        'A shift pairing already exists for this campus and login shift.',
      );
    }

    const mapping = this.pairShiftMappingRepository.create({
      campus: { id: campusId },
      shift: loginShift,
      pairedShift: logoutShift,
      created_by: String(user.sub),
    });

    const savedMapping =
      await this.pairShiftMappingRepository.save(mapping);

    return this.pairShiftMappingRepository.findOne({
      where: {
        id: savedMapping.id,
      },
      relations: {
        campus: true,
        shift: true,
        pairedShift: true,
      },
    });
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
        deleted_at: IsNull(),
      },
      relations: {
        campus: true,
        shift: true,
        pairedShift: true,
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

    const existingMapping =
      await this.pairShiftMappingRepository.findOne({
        where: {
          campus: { id: campusId },
          shift: { id: loginShift.id },
          deleted_at: IsNull(),
        },
      });

    if (existingMapping && existingMapping.id !== mappingId) {
      throw new ConflictException(
        'A shift pairing already exists for this campus and login shift.',
      );
    }

    mapping.shift = loginShift;
    mapping.pairedShift = logoutShift;
    mapping.updated_by = String(user.sub);

    await this.pairShiftMappingRepository.save(mapping);

    return this.pairShiftMappingRepository.findOne({
      where: {
        id: mapping.id,
      },
      relations: {
        campus: true,
        shift: true,
        pairedShift: true,
      },
    });
  }

  async deleteShiftPair(
    user: { sub: number; campusId: number },
    mappingId: number,
  ) {
    const mapping = await this.pairShiftMappingRepository.findOne({
      where: {
        id: mappingId,
        campus: { id: user.campusId },
        deleted_at: IsNull(),
      },
    });

    if (!mapping) {
      throw new NotFoundException(
        'Shift pairing not found in the selected campus.',
      );
    }

    mapping.deleted_at = new Date();
    mapping.updated_by = String(user.sub);

    await this.pairShiftMappingRepository.save(mapping);

    return {
      message: 'Shift pairing deleted successfully.',
      id: mapping.id,
    };
  }

  // ==========================================
  // DUTY DATE CALCULATION
  // ==========================================

  private getLogoutDate(
    loginDate: string,
    loginShift: Shift | null,
    logoutShift: Shift | null,
  ): string | null {
    if (!logoutShift) {
      return null;
    }

    if (!loginShift) {
      return loginDate;
    }

    const loginTime = loginShift.loginTime;
    const logoutTime = logoutShift.logoutTime;

    if (!loginTime) {
      throw new BadRequestException(
        'The selected login shift does not have a login time configured.',
      );
    }

    if (!logoutTime) {
      throw new BadRequestException(
        'The selected logout shift does not have a logout time configured.',
      );
    }

    const toMinutes = (time: string, label: string): number => {
      if (!/^\d{2}:\d{2}$/.test(time)) {
        throw new BadRequestException(
          `Invalid ${label}. Expected HH:mm format.`,
        );
      }

      const [hours, minutes] = time.split(':').map(Number);

      if (hours > 23 || minutes > 59) {
        throw new BadRequestException(
          `Invalid ${label}. Expected a valid time.`,
        );
      }

      return hours * 60 + minutes;
    };

    const loginMinutes = toMinutes(loginTime, 'login time');
    const logoutMinutes = toMinutes(logoutTime, 'logout time');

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

  // ==========================================
  // DUTY SHIFT VALIDATION
  // ==========================================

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

    // A LOGIN shift is mandatory in both modes.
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

    let logoutShift: Shift | null = null;

    // ==========================================
    // INDEPENDENT MODE ON
    // Both shifts must be independently selected.
    // ==========================================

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

      return {
        loginShift,
        logoutShift,
      };
    }

    // ==========================================
    // PAIRED MODE OFF
    // Automatically resolve mapped LOGOUT shift.
    // ==========================================

    const pairMapping =
      await this.pairShiftMappingRepository.findOne({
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
        'No active logout mapping exists for the selected login shift.',
      );
    }

    logoutShift = await this.shiftRepository.findOne({
      where: {
        id: pairMapping.pairedShift.id,
        campus: { id: campusId },
        shiftDirection: ShiftDirection.LOGOUT,
        deleted_at: IsNull(),
      },
    });

    if (!logoutShift) {
      throw new BadRequestException(
        'The mapped logout shift is no longer active or valid.',
      );
    }

    // If the caller supplied a logout ID, it must match
    // the campus-configured mapping.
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

  // ==========================================
  // CREATE DUTY
  // ==========================================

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

    const existing = await this.employeeScheduleRepository.findOne({
      where: {
        employee: { id: employee.id },
        scheduleDate: dto.loginDate,
        deleted_at: IsNull(),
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

    const duty = this.employeeScheduleRepository.create({
      campus: { id: user.campusId },
      project,
      employee,
      scheduleDate: dto.loginDate,
      loginShift,
      logoutShift,

      logoutDate: this.getLogoutDate(
        dto.loginDate,
        loginShift,
        logoutShift,
      ),

      loginStatus: loginShift
        ? ScheduleStatus.SCHEDULED
        : null,

      logoutStatus: logoutShift
        ? ScheduleStatus.SCHEDULED
        : null,

      loginSource: loginShift
        ? ScheduleSource.MANAGER
        : null,

      logoutSource: logoutShift
        ? ScheduleSource.MANAGER
        : null,

      loginUpdatedAt: loginShift ? now : null,
      logoutUpdatedAt: logoutShift ? now : null,

      created_by: String(user.sub),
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

  // ==========================================
  // DELETE DUTY (SOFT DELETE)
  // ==========================================

  async deleteDuty(
    user: { sub: number; campusId: number },
    dutyId: number,
  ) {
    const duty = await this.employeeScheduleRepository.findOne({
      where: {
        id: dutyId,
        campus: { id: user.campusId },
        deleted_at: IsNull(),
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

    if (
      duty.loginStatus === ScheduleStatus.CANCELLED &&
      duty.logoutStatus === ScheduleStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'Cancelled duty cannot be deleted.',
      );
    }

    duty.deleted_at = new Date();
    duty.updated_by = String(user.sub);

    await this.employeeScheduleRepository.save(duty);

    return {
      message: 'Duty deleted successfully.',
      id: duty.id,
    };
  }

  // ==========================================
  // UPDATE DUTY
  // ==========================================

  async updateDuty(
    user: { sub: number; campusId: number },
    dutyId: number,
    dto: UpdateEmployeeScheduleDto,
  ) {
    const duty = await this.employeeScheduleRepository.findOne({
      where: {
        id: dutyId,
        campus: { id: user.campusId },
        deleted_at: IsNull(),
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

    if (
      duty.loginStatus === ScheduleStatus.CANCELLED &&
      duty.logoutStatus === ScheduleStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'Cancelled duty cannot be updated.',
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

    const loginDate = dto.loginDate ?? duty.scheduleDate;

    await this.validateDutyDate(
      user.campusId,
      loginDate,
    );

    const duplicate = await this.employeeScheduleRepository.findOne({
      where: {
        employee: { id: employeeId },
        scheduleDate: loginDate,
        deleted_at: IsNull(),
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

    const now = new Date();

    duty.campus = { id: user.campusId } as EmployeeSchedule['campus'];
    duty.project = project;
    duty.employee = employee;
    duty.scheduleDate = loginDate;
    duty.loginShift = loginShift;
    duty.logoutShift = logoutShift;

    duty.logoutDate = this.getLogoutDate(
      loginDate,
      loginShift,
      logoutShift,
    );

    if (
      dto.loginShiftId !== undefined ||
      dto.loginDate !== undefined
    ) {
      duty.loginStatus = loginShift
        ? ScheduleStatus.SCHEDULED
        : null;

      duty.loginSource = loginShift
        ? ScheduleSource.MANAGER
        : null;

      duty.loginUpdatedAt = loginShift ? now : null;
      duty.loginOverrideReason = null;
    }

    if (
      dto.logoutShiftId !== undefined ||
      dto.loginShiftId !== undefined ||
      dto.loginDate !== undefined
    ) {
      duty.logoutStatus = logoutShift
        ? ScheduleStatus.SCHEDULED
        : null;

      duty.logoutSource = logoutShift
        ? ScheduleSource.MANAGER
        : null;

      duty.logoutUpdatedAt = logoutShift ? now : null;
      duty.logoutOverrideReason = null;
    }

    duty.updated_by = String(user.sub);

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
