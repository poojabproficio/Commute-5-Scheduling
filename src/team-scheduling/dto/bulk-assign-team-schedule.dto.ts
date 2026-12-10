
import {
  IsArray,
  IsDateString,
  IsIn,
  IsInt,
  IsOptional,
  ArrayMinSize,
  ArrayUnique,
  Min,
} from 'class-validator';

export class BulkAssignTeamScheduleDto {
  @IsDateString()
  date!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  employeeIds!: number[];

  @IsIn(['ASSIGN', 'CLEAR'])
  action!: 'ASSIGN' | 'CLEAR';

  @IsOptional()
  @IsInt()
  @Min(1)
  loginShiftId?: number | null;

    @IsOptional()
  @IsIn(['LOGIN', 'LOGOUT', 'BOTH'])
  clearScope?: 'LOGIN' | 'LOGOUT' | 'BOTH';
  
  @IsOptional()
  @IsInt()
  @Min(1)
  logoutShiftId?: number | null;
}
