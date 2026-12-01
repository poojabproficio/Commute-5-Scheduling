
import {
  Injectable,
  NotFoundException,
  ForbiddenException,
} from '@nestjs/common';

import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, Repository } from 'typeorm';

import { UserEmployeeMapping } from './entities/user-employee-mapping.entity.js';
import { ProjectEmployeeMapping } from './entities/project-employee-mapping.entity.js';

import { ProjectEmployeeMappingType } from './enums/project-employee-mapping-type.enum.js';

import {

  Between,
  In,
} from 'typeorm';

import { Schedule } from '../scheduling/entities/scheduling.entity.js';

import { TeamSchedule } from './entities/team-schedule.entity.js';
import { Holiday } from '../holiday/entities/holiday.entity/holiday.entity.js';

@Injectable()
export class TeamSchedulingService {
  constructor(
    @InjectRepository(UserEmployeeMapping)
    private readonly userEmployeeMappingRepository: Repository<UserEmployeeMapping>,

    @InjectRepository(ProjectEmployeeMapping)
    private readonly projectEmployeeMappingRepository: Repository<ProjectEmployeeMapping>,

    @InjectRepository(TeamSchedule)
private readonly teamScheduleRepository: Repository<TeamSchedule>,

@InjectRepository(Schedule)
private readonly scheduleRepository: Repository<Schedule>,

@InjectRepository(Holiday)
private readonly holidayRepository: Repository<Holiday>,
  ) {}

  // Resolve the logged-in User to their Employee ID for this campus.
  private async getAuthenticatedEmployeeId(
    userId: number,
    campusId: number,
  ): Promise<number> {
    const userEmployeeMapping =
      await this.userEmployeeMappingRepository.findOne({
        where: {
          user: { id: userId },
          campus: { id: campusId },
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

  // GET /team-scheduling/projects
  // Return projects where the logged-in employee is a MANAGER.
  async getManagerProjects(userId: number, campusId: number) {
    const employeeId = await this.getAuthenticatedEmployeeId(
      userId,
      campusId,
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

  // GET /team-scheduling/projects/:projectId/employees
  // Return MANAGER and SPOC employees for the selected project.
  async getProjectEmployees(
    userId: number,
    campusId: number,
    projectId: number,
    search?: string,
  ) {
    const managerEmployeeId = await this.getAuthenticatedEmployeeId(
      userId,
      campusId,
    );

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

    // Optional search by employee name, employee code, or employee ID.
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

    return {
      projectId,
      employees: employees.map((employee) => ({
        id: employee.employeeId,
        employeeName: employee.employeeName,
        employeeCode: employee.employeeCode,
        mappingType: employee.mappingType,
      })),
    };
  }




  // GET /team-scheduling/projects/:projectId/week
  // Retrieve seven days of scheduling data for every project employee.
  async getProjectWeek(
    userId: number,
    campusId: number,
    projectId: number,
    startDate: string,
  ) {
    // Validate the date format and calendar date.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      throw new NotFoundException(
        'startDate must be in YYYY-MM-DD format',
      );
    }

    const weekStart = new Date(`${startDate}T00:00:00.000Z`);

    if (
      Number.isNaN(weekStart.getTime()) ||
      weekStart.toISOString().slice(0, 10) !== startDate
    ) {
      throw new NotFoundException('Invalid start date');
    }

    // The weekly grid always starts on Monday.
    if (weekStart.getUTCDay() !== 1) {
      throw new ForbiddenException(
        'startDate must be a Monday',
      );
    }

    const addDays = (date: Date, days: number): string => {
      const result = new Date(date);
      result.setUTCDate(result.getUTCDate() + days);
      return result.toISOString().slice(0, 10);
    };

    const weekEndDate = addDays(weekStart, 6);

    // Verify manager access and retrieve project employees.
    const projectData = await this.getProjectEmployees(
      userId,
      campusId,
      projectId,
    );

    const employees = projectData.employees;

    // Retrieve campus scheduling configuration.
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

    // Retrieve holidays for this campus and week.
    const holidays = await this.holidayRepository.find({
      where: {
        campusId,
        date: Between(startDate, weekEndDate),
        deleted_at: IsNull(),
      },
    });

    // Retrieve previously saved team schedules.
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

    // Build a lookup for holidays by date.
    const holidayMap = new Map(
      holidays.map((holiday) => [holiday.date, holiday]),
    );

    // Build a lookup for saved employee schedules.
    const savedScheduleMap = new Map(
      savedSchedules.map((item) => [
        `${item.employee.id}_${item.scheduleDate}`,
        item,
      ]),
    );

    // Calculate today's date in India.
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
          isWithinAdvanceLimit: date <= maxAdvanceDateString,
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

}
