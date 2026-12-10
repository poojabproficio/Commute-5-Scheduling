import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  ParseIntPipe,
  Query,
  Req,
  Body,
  UseGuards,
  BadRequestException,
} from '@nestjs/common';

import { TeamSchedulingService } from './team-scheduling.service.js';

// Type-only import: required when a decorated parameter uses an
// imported interface (isolatedModules / emitDecoratorMetadata).
import type {
  TeamEmployeeQuery,
  TeamWeekQuery,
} from './team-scheduling.service.js';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';

import { BulkSaveTeamScheduleDto } from './dto/bulk-save-team-schedule.dto.js';
import { BulkAssignTeamScheduleDto } from './dto/bulk-assign-team-schedule.dto.js';
import { UpdateTeamScheduleAssignmentDto } from './dto/update-team-schedule-assignment.dto.js';

// =========================================================
// AUTHENTICATED REQUEST TYPE
// =========================================================

interface TeamSchedulingPrincipal {
  sub: number;
  campusId: number;
  accountType?: string;
}

interface TeamSchedulingRequest {
  user: TeamSchedulingPrincipal;
}

// =========================================================
// TEAM SCHEDULING CONTROLLER
// =========================================================

@Controller('team-scheduling')
@UseGuards(JwtAuthGuard)
export class TeamSchedulingController {
  constructor(
    private readonly teamSchedulingService: TeamSchedulingService,
  ) {}

  // =======================================================
  // GET MANAGER PROJECTS
  // GET /team-scheduling/projects
  // =======================================================

  @Get('projects')
  async getManagerProjects(
    @Req() req: TeamSchedulingRequest,
  ) {
    return this.teamSchedulingService.getManagerProjects(
      req.user,
    );
  }

  // =======================================================
  // GET PROJECT EMPLOYEES (PAGINATED + FILTERED)
  // GET /team-scheduling/projects/:projectId/employees
  //     ?limit=20&offset=0&name=&employeeCode=&search=
  // =======================================================

  @Get('projects/:projectId/employees')
  async getProjectEmployees(
    @Req() req: TeamSchedulingRequest,

    @Param('projectId', ParseIntPipe)
    projectId: number,

    @Query()
    query: TeamEmployeeQuery,
  ) {
    return this.teamSchedulingService.getProjectEmployees(
      req.user,
      projectId,
      query,
    );
  }

  // =======================================================
  // GET PROJECT WEEK (PAGINATED + FILTERED + SUMMARY)
  // GET /team-scheduling/projects/:projectId/week
  //     ?startDate=YYYY-MM-DD&limit=20&offset=0
  //     &name=&employeeCode=&days=MON,TUE,WED,THU,FRI
  // =======================================================

  @Get('projects/:projectId/week')
  async getProjectWeek(
    @Req() req: TeamSchedulingRequest,

    @Param('projectId', ParseIntPipe)
    projectId: number,

    @Query()
    query: TeamWeekQuery,
  ) {
    if (!query.startDate?.trim()) {
      throw new BadRequestException(
        'startDate query parameter is required',
      );
    }

    return this.teamSchedulingService.getProjectWeek(
      req.user,
      projectId,
      query,
    );
  }

  // =======================================================
  // GET PROJECT SHIFT OPTIONS
  // GET /team-scheduling/projects/:projectId/shift-options
  // =======================================================

  @Get('projects/:projectId/shift-options')
  async getProjectShiftOptions(
    @Req() req: TeamSchedulingRequest,

    @Param('projectId', ParseIntPipe)
    projectId: number,
  ) {
    return this.teamSchedulingService.getProjectShiftOptions(
      req.user,
      projectId,
    );
  }



    // =======================================================
  // IMMEDIATE BULK ASSIGNMENT (DRAG AND DROP)
  // POST /team-scheduling/projects/:projectId/assignments/bulk
  // =======================================================

  @Post('projects/:projectId/assignments/bulk')
  async bulkAssignTeamSchedule(
    @Req() req: TeamSchedulingRequest,

    @Param('projectId', ParseIntPipe)
    projectId: number,

    @Body()
    dto: BulkAssignTeamScheduleDto,
  ) {
    return this.teamSchedulingService.bulkAssignTeamSchedule(
      req.user,
      projectId,
      dto,
    );
  }


  
  // PATCH /team-scheduling/projects/:projectId/assignments/:employeeId
  @Patch('projects/:projectId/assignments/:employeeId')
  async updateAssignment(
    @Req() req: TeamSchedulingRequest,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Param('employeeId', ParseIntPipe) employeeId: number,
    @Body() dto: UpdateTeamScheduleAssignmentDto,
  ) {
    return this.teamSchedulingService.updateTeamScheduleAssignment(
      req.user,
      projectId,
      employeeId,
      dto,
    );
  }

  
  // =======================================================
  // BULK SAVE PROJECT WEEK
  // POST /team-scheduling/projects/:projectId/bulk-save
  // =======================================================

  @Post('projects/:projectId/bulk-save')
  async bulkSaveProjectWeek(
    @Req() req: TeamSchedulingRequest,

    @Param('projectId', ParseIntPipe)
    projectId: number,

    @Body()
    dto: BulkSaveTeamScheduleDto,
  ) {
    return this.teamSchedulingService.bulkSaveProjectWeek(
      req.user,
      projectId,
      dto,
    );
  }
}