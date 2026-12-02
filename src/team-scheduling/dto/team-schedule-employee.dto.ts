
import {
  IsArray,
  IsInt,
  IsOptional,
  IsDateString,
  Min,
  ArrayMinSize,
  ArrayMaxSize,
  ValidateNested,
} from 'class-validator';

import { Type } from 'class-transformer';

export class TeamScheduleDayDto {
  @IsDateString()
  date!: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  loginShiftId?: number | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  logoutShiftId?: number | null;
}

export class TeamScheduleEmployeeDto {
  @IsInt()
  @Min(1)
  employeeId!: number;

  @IsArray()
  @ArrayMinSize(7)
  @ArrayMaxSize(7)
  @ValidateNested({ each: true })
  @Type(() => TeamScheduleDayDto)
  days!: TeamScheduleDayDto[];
}
