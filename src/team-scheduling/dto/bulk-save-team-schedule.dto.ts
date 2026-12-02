
import {
  IsArray,
  IsDateString,
  ArrayMinSize,
  ValidateNested,
} from 'class-validator';

import { Type } from 'class-transformer';

import { TeamScheduleEmployeeDto } from './team-schedule-employee.dto.js';

export class BulkSaveTeamScheduleDto {
  @IsDateString()
  weekStartDate!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => TeamScheduleEmployeeDto)
  employees!: TeamScheduleEmployeeDto[];
}
