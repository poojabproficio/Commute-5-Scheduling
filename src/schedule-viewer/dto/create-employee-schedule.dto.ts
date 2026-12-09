
import { Type } from 'class-transformer';
import {
  IsInt,
  IsDateString,
  Min,
  IsOptional,
} from 'class-validator';

export class CreateEmployeeScheduleDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  employeeId!: number;

  @IsDateString()
  loginDate!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  loginShiftId!: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  logoutShiftId?: number | null;
}
