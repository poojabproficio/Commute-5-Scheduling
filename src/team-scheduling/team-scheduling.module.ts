
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Campus } from '../campus/entities/campus.entity.js';
import { Employee } from '../Employee/entities/employee.entity.js';
import { Shift } from '../Shift/entities/shift.entity.js';
import { User } from '../user/entities/user.entity.js';
import { Project } from './entities/project.entity.js';
import { ProjectEmployeeMapping } from './entities/project-employee-mapping.entity.js';
import { UserEmployeeMapping } from './entities/user-employee-mapping.entity.js';

import { EmployeeSchedule } from '../schedule-viewer/entities/employee-schedule.entity.js';

import { Schedule } from '../scheduling/entities/scheduling.entity.js';
import { Holiday } from '../holiday/entities/holiday.entity/holiday.entity.js';
import { PairShiftMapping } from '../schedule-viewer/entities/pair-shift-mapping.entity.js';

import { TeamSchedulingService } from './team-scheduling.service.js';
import { TeamSchedulingController } from './team-scheduling.controller.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Campus,
      Employee,
      Shift,
      Project,
      ProjectEmployeeMapping,
      UserEmployeeMapping,
      EmployeeSchedule,
      Schedule,
      Holiday,
        User,
      PairShiftMapping,
    ]),
  ],
  controllers: [TeamSchedulingController],
  providers: [TeamSchedulingService],
  exports: [TeamSchedulingService],
})
export class TeamSchedulingModule {}
