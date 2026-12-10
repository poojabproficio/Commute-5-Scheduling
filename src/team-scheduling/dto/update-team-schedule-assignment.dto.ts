import { IsDateString, IsInt, IsOptional, Min } from 'class-validator';

export class UpdateTeamScheduleAssignmentDto {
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