
import {
  Controller,
  Get,
  Post,
  Param,
  ParseIntPipe,
  Query,
  Req,
  Body,
  UseGuards,
} from '@nestjs/common';

import { TeamSchedulingService } from './team-scheduling.service.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';
import { BulkSaveTeamScheduleDto } from './dto/bulk-save-team-schedule.dto.js';

@Controller('team-scheduling')
@UseGuards(JwtAuthGuard)
export class TeamSchedulingController {
  constructor(
    private readonly teamSchedulingService: TeamSchedulingService,
  ) {}

  @Get('projects')
  async getManagerProjects(@Req() req: any) {
    return this.teamSchedulingService.getManagerProjects(
      req.user,
    );
  }

  @Get('projects/:projectId/employees')
  async getProjectEmployees(
    @Req() req: any,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Query('search') search?: string,
  ) {
    return this.teamSchedulingService.getProjectEmployees(
      req.user,
      projectId,
      search,
    );
  }

  @Get('projects/:projectId/week')
  async getProjectWeek(
    @Req() req: any,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Query('startDate') startDate: string,
  ) {
    return this.teamSchedulingService.getProjectWeek(
      req.user,
      projectId,
      startDate,
    );
  }


  @Get('projects/:projectId/shift-options')
  async getProjectShiftOptions(
    @Req() req: any,
    @Param('projectId', ParseIntPipe) projectId: number,
  ) {
    return this.teamSchedulingService.getProjectShiftOptions(
      req.user,
      projectId,
    );
  }


  @Post('projects/:projectId/bulk-save')
  async bulkSaveProjectWeek(
    @Req() req: any,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Body() dto: BulkSaveTeamScheduleDto,
  ) {
    return this.teamSchedulingService.bulkSaveProjectWeek(
      req.user,
      projectId,
      dto,
    );
  }
}
