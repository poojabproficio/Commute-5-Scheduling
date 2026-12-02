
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

interface TeamSchedulingPrincipal {
  sub: number;
  campusId: number;
  accountType?: string;
}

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
  // RESOLVE AUTHENTICATED EMPLOYEE
  // =========================================================

  private async getAuthenticatedEmployeeId(
    principal: TeamSchedulingPrincipal,
  ): Promise<number> {

    // Employee login:
    // JWT sub already contains Employee table ID.
    if (principal.accountType === 'EMPLOYEE') {
      return principal.sub;
    }

    // Normal User login:
    // Resolve Employee ID through UserEmployeeMapping.
    const userEmployeeMapping =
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

    if (!userEmployeeMapping) {
      throw new NotFoundException(
        'No employee mapping found for this user and campus',
      );
    }

    return userEmployeeMapping.employee.id;
  }

  // =========================================================
  // GET MANAGER PROJECTS
  // GET /team-scheduling/projects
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
      .innerJoin('mapping.project', 'project')
      .innerJoin('mapping.campus', 'campus')
      .where('mapping.employee_id = :employeeId', { employeeId })
      .andWhere('mapping.campus_id = :campusId', { campusId })
      .andWhere('mapping.mapping_type = :mappingType', {
        mappingType: ProjectEmployeeMappingType.MANAGER,
      })
      .andWhere('mapping.deleted_at IS NULL')
      .andWhere('project.deleted_at IS NULL')
      .andWhere('campus.deleted_at IS NULL')
      .select('project.id', 'projectId')
      .addSelect('project.project_name', 'projectName')
      .distinct(true)
      .orderBy('project.project_name', 'ASC')
      .getRawMany();

    return {
      employeeId,
      projects: mappings.map((mapping) => ({
        id: mapping.projectId,
        projectName: mapping.projectName,
      })),
    };
  }

  // =========================================================
  // GET PROJECT EMPLOYEES
  // GET /team-scheduling/projects/:projectId/employees
  // =========================================================

  async getProjectEmployees(
    principal: TeamSchedulingPrincipal,
    projectId: number,
    search?: string,
  ) {
    const campusId = principal.campusId;

    const managerEmployeeId =
      await this.getAuthenticatedEmployeeId(principal);

    // Confirm that the logged-in employee manages this project.
    const managerAccess =
      await this.projectEmployeeMappingRepository.findOne({
        where: {
          employee: { id: managerEmployeeId },
          project: { id: projectId },
          campus: { id: campusId },
          mappingType: ProjectEmployeeMappingType.MANAGER,
          deleted_at: IsNull(),
        },
      });

    if (!managerAccess) {
      throw new ForbiddenException(
        'You do not have manager access to this project',
      );
    }

    const query = this.projectEmployeeMappingRepository
      .createQueryBuilder('mapping')
      .innerJoin('mapping.employee', 'employee')
      .innerJoin('mapping.project', 'project')
      .innerJoin('mapping.campus', 'campus')
      .where('mapping.project_id = :projectId', { projectId })
      .andWhere('mapping.campus_id = :campusId', { campusId })
      .andWhere('mapping.mapping_type IN (:...mappingTypes)', {
        mappingTypes: [
          ProjectEmployeeMappingType.MANAGER,
          ProjectEmployeeMappingType.SPOC,
        ],
      })
      .andWhere('mapping.deleted_at IS NULL')
      .andWhere('employee.deleted_at IS NULL')
      .andWhere('project.deleted_at IS NULL')
      .andWhere('campus.deleted_at IS NULL')
      .select('employee.id', 'employeeId')
      .addSelect('employee.employeeName', 'employeeName')
      .addSelect('employee.employeeId', 'employeeCode')
      .addSelect('mapping.mappingType', 'mappingType')
      .orderBy('employee.employeeName', 'ASC');

    // Optional search by employee name, employee code, or ID.
    const searchText = search?.trim();

    if (searchText) {
      query.andWhere(
        `(
          LOWER(employee.employeeName) LIKE LOWER(:search)
          OR LOWER(employee.employeeId) LIKE LOWER(:search)
          OR CAST(employee.id AS NVARCHAR(20)) LIKE :search
        )`,
        { search: `%${searchText}%` },
      );
    }

    const employees = await query.getRawMany();

    // Deduplicate employees if they have both MANAGER and SPOC mappings.
    const employeeMap = new Map<number, any>();

    for (const employee of employees) {
      const id = Number(employee.employeeId);

      const existing = employeeMap.get(id);

      if (existing) {
        if (existing.mappingType !== employee.mappingType) {
          existing.mappingType = 'MANAGER, SPOC';
        }
      } else {
        employeeMap.set(id, {
          id,
          employeeName: employee.employeeName,
          employeeCode: employee.employeeCode,
          mappingType: employee.mappingType,
        });
      }
    }

    return {
      projectId,
      employees: Array.from(employeeMap.values()),
    };
  }





  // =========================================================
  // GET TEAM SCHEDULING SHIFT OPTIONS
  // GET /team-scheduling/projects/:projectId/shift-options
  // =========================================================

  async getProjectShiftOptions(
    principal: TeamSchedulingPrincipal,
    projectId: number,
  ) {
    const campusId = principal.campusId;

    // Verify that the logged-in employee manages this project.
    const managerEmployeeId =
      await this.getAuthenticatedEmployeeId(principal);

    const managerAccess =
      await this.projectEmployeeMappingRepository.findOne({
        where: {
          employee: { id: managerEmployeeId },
          project: { id: projectId },
          campus: { id: campusId },
          mappingType: ProjectEmployeeMappingType.MANAGER,
          deleted_at: IsNull(),
        },
      });

    if (!managerAccess) {
      throw new ForbiddenException(
        'You do not have manager access to this project',
      );
    }

    // Get campus scheduling configuration.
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

    // Get all active campus shifts.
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

    // Independent login/logout enabled:
    // Return all login and logout shifts separately.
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

    // Independent login/logout disabled:
    // Only return login shifts having active campus mappings.
    const pairMappings =
      loginShifts.length > 0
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
        const login = activeShiftMap.get(mapping.shift.id);
        const logout = activeShiftMap.get(mapping.pairedShift.id);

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
  // GET /team-scheduling/projects/:projectId/week
  // =========================================================

  async getProjectWeek(
    principal: TeamSchedulingPrincipal,
    projectId: number,
    startDate: string,
  ) {
    const campusId = principal.campusId;

    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      throw new BadRequestException(
        'startDate must be in YYYY-MM-DD format',
      );
    }

    const weekStart = new Date(`${startDate}T00:00:00.000Z`);

    if (
      Number.isNaN(weekStart.getTime()) ||
      weekStart.toISOString().slice(0, 10) !== startDate
    ) {
      throw new BadRequestException('Invalid start date');
    }

    if (weekStart.getUTCDay() !== 1) {
      throw new BadRequestException(
        'startDate must be a Monday',
      );
    }

    const addDays = (date: Date, days: number): string => {
      const result = new Date(date);
      result.setUTCDate(result.getUTCDate() + days);
      return result.toISOString().slice(0, 10);
    };

    const weekEndDate = addDays(weekStart, 6);

    const projectData = await this.getProjectEmployees(
      principal,
      projectId,
    );

    const employees = projectData.employees;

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

    const holidays = await this.holidayRepository.find({
      where: {
        campusId,
        date: Between(startDate, weekEndDate),
        deleted_at: IsNull(),
      },
    });

    const employeeIds = employees.map(
      (employee) => employee.id,
    );

    const savedSchedules = employeeIds.length
      ? await this.teamScheduleRepository.find({
          where: {
            campus: { id: campusId },
            project: { id: projectId },
            employee: { id: In(employeeIds) },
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

    const holidayMap = new Map(
      holidays.map((holiday) => [holiday.date, holiday]),
    );

    const savedScheduleMap = new Map(
      savedSchedules.map((item) => [
        `${item.employee.id}_${item.scheduleDate}`,
        item,
      ]),
    );

    const indiaDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

    const today = new Date(`${indiaDate}T00:00:00.000Z`);

    const maxAdvanceDate = new Date(today);

    maxAdvanceDate.setUTCDate(
      maxAdvanceDate.getUTCDate() + schedule.maxAdvanceDays,
    );

    const maxAdvanceDateString = maxAdvanceDate
      .toISOString()
      .slice(0, 10);

    const weekdays = [
      'Sunday',
      'Monday',
      'Tuesday',
      'Wednesday',
      'Thursday',
      'Friday',
      'Saturday',
    ];

    const workingDaySettings: Record<number, boolean> = {
      0: schedule.worksSun,
      1: schedule.worksMon,
      2: schedule.worksTue,
      3: schedule.worksWed,
      4: schedule.worksThu,
      5: schedule.worksFri,
      6: schedule.worksSat,
    };

    const resultEmployees = employees.map((employee) => {
      const days = Array.from({ length: 7 }, (_, index) => {
        const date = addDays(weekStart, index);

        const dateObject = new Date(`${date}T00:00:00.000Z`);

        const weekday = dateObject.getUTCDay();

        const holiday = holidayMap.get(date);

        const savedSchedule = savedScheduleMap.get(
          `${employee.id}_${date}`,
        );

        const dayType = holiday
          ? 'HOLIDAY'
          : workingDaySettings[weekday]
            ? 'WORKING'
            : 'WEEK_OFF';

        const isSchedulingBlocked =
          dayType === 'WEEK_OFF' ||
          (
            dayType === 'HOLIDAY' &&
            schedule.blockHolidays &&
            holiday?.blockScheduling === true
          );

        return {
          date,
          dayName: weekdays[weekday],
          dayType,
          holidayName: holiday?.name ?? null,
          isSchedulingBlocked,
          isWithinAdvanceLimit: date >= indiaDate &&
            date <= maxAdvanceDateString,
          savedScheduleId: savedSchedule?.id ?? null,

          loginShift: savedSchedule?.loginShift
            ? {
                id: savedSchedule.loginShift.id,
                shiftName: savedSchedule.loginShift.shiftName,
                cabTime: savedSchedule.loginShift.cabTime,
              }
            : null,

          logoutShift: savedSchedule?.logoutShift
            ? {
                id: savedSchedule.logoutShift.id,
                shiftName: savedSchedule.logoutShift.shiftName,
                cabTime: savedSchedule.logoutShift.cabTime,
              }
            : null,

          logoutDate: savedSchedule?.logoutDate ?? null,
        };
      });

      return {
        employeeId: employee.id,
        employeeName: employee.employeeName,
        employeeCode: employee.employeeCode,
        mappingType: employee.mappingType,
        days,
      };
    });

    return {
      projectId,
      weekStartDate: startDate,
      weekEndDate,
      maxAdvanceDate: maxAdvanceDateString,
      interlockLoginLogout: schedule.interlockLoginLogout,
      employees: resultEmployees,
    };
  }

  // =========================================================
  // BULK SAVE PROJECT WEEK
  // POST /team-scheduling/projects/:projectId/bulk-save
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

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dto.weekStartDate)) {
      throw new BadRequestException(
        'weekStartDate must be in YYYY-MM-DD format',
      );
    }

    const weekStart = new Date(
      `${dto.weekStartDate}T00:00:00.000Z`,
    );

    if (
      Number.isNaN(weekStart.getTime()) ||
      weekStart.toISOString().slice(0, 10) !== dto.weekStartDate
    ) {
      throw new BadRequestException('Invalid week start date');
    }

    if (weekStart.getUTCDay() !== 1) {
      throw new BadRequestException(
        'weekStartDate must be a Monday',
      );
    }

    const addDays = (date: Date, days: number): string => {
      const result = new Date(date);
      result.setUTCDate(result.getUTCDate() + days);
      return result.toISOString().slice(0, 10);
    };

    const weekEndDate = addDays(weekStart, 6);

    if (!dto.employees?.length) {
      throw new BadRequestException(
        'At least one employee must be provided',
      );
    }

    // ---------------------------------------------------------
    // 2. Verify manager access and project employees.
    // ---------------------------------------------------------

    const projectData = await this.getProjectEmployees(
      principal,
      projectId,
    );

    const allowedEmployeeIds = new Set(
      projectData.employees.map((employee) => employee.id),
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

      const expectedDates = Array.from(
        { length: 7 },
        (_, index) => addDays(weekStart, index),
      );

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
    // 3. Get scheduling configuration.
    // ---------------------------------------------------------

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

    // ---------------------------------------------------------
    // 4. Get holidays for the selected week.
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
    // 5. Calculate advance scheduling limit.
    // ---------------------------------------------------------

    const indiaDate = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

    const today = new Date(`${indiaDate}T00:00:00.000Z`);

    const maxAdvanceDate = new Date(today);

    maxAdvanceDate.setUTCDate(
      maxAdvanceDate.getUTCDate() + schedule.maxAdvanceDays,
    );

    const maxAdvanceDateString = maxAdvanceDate
      .toISOString()
      .slice(0, 10);

    const workingDaySettings: Record<number, boolean> = {
      0: schedule.worksSun,
      1: schedule.worksMon,
      2: schedule.worksTue,
      3: schedule.worksWed,
      4: schedule.worksThu,
      5: schedule.worksFri,
      6: schedule.worksSat,
    };

    // ---------------------------------------------------------
    // 6. Collect requested shift IDs.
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
        typeof id === 'number' && Number.isInteger(id),
    );

    // ---------------------------------------------------------
    // 7. Execute the complete save in one transaction.
    // ---------------------------------------------------------

    return this.dataSource.transaction(async (manager) => {
      const shiftRepository = manager.getRepository(Shift);

      const pairMappingRepository =
        manager.getRepository(PairShiftMapping);

      const teamScheduleRepository =
        manager.getRepository(TeamSchedule);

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
      // 8. Get campus-wide login/logout pair mappings.
      // -------------------------------------------------------

      const loginShiftIds = Array.from(
        new Set(
          dto.employees.flatMap((employee) =>
            employee.days
              .map((day) => day.loginShiftId)
              .filter(
                (id): id is number =>
                  typeof id === 'number',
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

        const pairedShiftIds = pairMappings.map(
          (mapping) => mapping.pairedShift.id,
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
      // 9. Validate every employee and all seven days.
      // -------------------------------------------------------

      const recordsToSave: Partial<TeamSchedule>[] = [];

      for (const employee of dto.employees) {
        for (const day of employee.days) {
          const loginShiftId = day.loginShiftId ?? null;

          let logoutShiftId = day.logoutShiftId ?? null;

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
            day.date < indiaDate ||
            day.date > maxAdvanceDateString;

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
          // Validate login shift.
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
          // Independent login/logout disabled:
          // Automatically resolve paired logout shift.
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

              logoutShiftId = pairMapping.pairedShift.id;

              const mappedLogoutShift =
                shiftMap.get(logoutShiftId) ?? null;

              if (
                !mappedLogoutShift ||
                mappedLogoutShift.shiftDirection !==
                  ShiftDirection.LOGOUT
              ) {
                throw new BadRequestException(
                  `Invalid paired logout shift for login shift ${loginShiftId}`,
                );
              }

              logoutShift = mappedLogoutShift;
            } else if (logoutShiftId !== null) {
              throw new BadRequestException(
                'A logout shift cannot be selected without a login shift when independent login/logout is disabled',
              );
            }
          } else {
            // -------------------------------------------------
            // Independent login/logout enabled:
            // Validate separately selected logout shift.
            // -------------------------------------------------

            if (logoutShiftId !== null) {
              logoutShift = shiftMap.get(logoutShiftId) ?? null;

              if (!logoutShift) {
                throw new BadRequestException(
                  `Invalid or inactive logout shift ${logoutShiftId} for campus ${campusId}`,
                );
              }

              if (
                logoutShift.shiftDirection !== ShiftDirection.LOGOUT
              ) {
                throw new BadRequestException(
                  `Shift ${logoutShiftId} must be a LOGOUT shift`,
                );
              }
            }
          }

          // ---------------------------------------------------
          // 10. Calculate overnight logout date.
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
                ? addDays(dateObject, 1)
                : day.date;
          } else if (logoutShift) {
            logoutDate = day.date;
          }

          recordsToSave.push({
            campus: { id: campusId } as any,
            project: { id: projectId } as any,
            employee: { id: employee.employeeId } as any,
            scheduleDate: day.date,
            dayType,
            loginShift,
            logoutShift,
            logoutDate,
            created_by: String(userId),
          });
        }
      }

      // -------------------------------------------------------
      // 11. Load existing records for update.
      // -------------------------------------------------------

      const employeeIds = dto.employees.map(
        (employee) => employee.employeeId,
      );

      const existingRecords = await teamScheduleRepository.find({
        where: {
          campus: { id: campusId },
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
        },
      });

      const existingRecordMap = new Map(
        existingRecords.map((record) => [
          `${record.employee.id}_${record.scheduleDate}`,
          record,
        ]),
      );

      const finalRecords: TeamSchedule[] = [];

      for (const recordData of recordsToSave) {
        const employeeId = (recordData.employee as any).id;

        const key = `${employeeId}_${recordData.scheduleDate}`;

        const existingRecord = existingRecordMap.get(key);

        if (existingRecord) {
          if (
            existingRecord.project.id !== projectId ||
            existingRecord.campus.id !== campusId
          ) {
            throw new ConflictException(
              `Employee ${employeeId} already has a schedule for ${recordData.scheduleDate} under another project`,
            );
          }

          existingRecord.dayType = recordData.dayType!;

          existingRecord.loginShift =
            recordData.loginShift as Shift | null;

          existingRecord.logoutShift =
            recordData.logoutShift as Shift | null;

          existingRecord.logoutDate =
            recordData.logoutDate ?? null;

          existingRecord.updated_by = String(userId);

          finalRecords.push(existingRecord);
        } else {
          finalRecords.push(
            teamScheduleRepository.create(recordData),
          );
        }
      }

      // -------------------------------------------------------
      // 12. Save every submitted daily record atomically.
      // -------------------------------------------------------

      const savedRecords =
        await teamScheduleRepository.save(finalRecords);

      return {
        message: 'Team schedules saved successfully',
        projectId,
        weekStartDate: dto.weekStartDate,
        weekEndDate,
        employeesSaved: dto.employees.length,
        dailyRecordsSaved: savedRecords.length,
      };
    });
  }
}
