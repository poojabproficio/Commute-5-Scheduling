
import {
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';

import { TeamSchedulingService } from './team-scheduling.service.js';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard.js';

@Controller('team-scheduling')
@UseGuards(JwtAuthGuard)
export class TeamSchedulingController {
  constructor(
    private readonly teamSchedulingService: TeamSchedulingService,
  ) {}

  // GET /team-scheduling/projects
  @Get('projects')
  async getManagerProjects(@Req() req: any) {
    return this.teamSchedulingService.getManagerProjects(
      Number(req.user.sub),
      Number(req.user.campusId),
    );
  }

  // GET /team-scheduling/projects/:projectId/employees
  @Get('projects/:projectId/employees')
  async getProjectEmployees(
    @Req() req: any,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Query('search') search?: string,
  ) {
    return this.teamSchedulingService.getProjectEmployees(
      Number(req.user.sub),
      Number(req.user.campusId),
      projectId,
      search,
    );
  }

  // GET /team-scheduling/projects/:projectId/week?startDate=YYYY-MM-DD
  @Get('projects/:projectId/week')
  async getProjectWeek(
    @Req() req: any,
    @Param('projectId', ParseIntPipe) projectId: number,
    @Query('startDate') startDate: string,
  ) {
    return this.teamSchedulingService.getProjectWeek(
      Number(req.user.sub),
      Number(req.user.campusId),
      projectId,
      startDate,
    );
  }
}
