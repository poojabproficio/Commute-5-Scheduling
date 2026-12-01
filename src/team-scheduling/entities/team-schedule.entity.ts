
import {
  Entity,
  Column,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';

import { BaseAuditEntity } from '../../common/entities/base.audit.entity.js';
import { Campus } from '../../campus/entities/campus.entity.js';
import { Employee } from '../../Employee/entities/employee.entity.js';
import { Shift } from '../../Shift/entities/shift.entity.js';
import { Project } from './project.entity.js';

export enum TeamScheduleDayType {
  WORKING = 'WORKING',
  WEEK_OFF = 'WEEK_OFF',
  HOLIDAY = 'HOLIDAY',
}

@Entity('team_schedule')
@Index(
  'UQ_team_schedule_employee_date',
  ['employee', 'scheduleDate'],
  {
    unique: true,
    where: 'deleted_at IS NULL',
  },
)
export class TeamSchedule extends BaseAuditEntity {

  @ManyToOne(() => Campus, {
    nullable: false,
    onDelete: 'NO ACTION',
  })
  @JoinColumn({ name: 'campus_id' })
  campus!: Campus;

  @ManyToOne(() => Project, {
    nullable: false,
    onDelete: 'NO ACTION',
  })
  @JoinColumn({ name: 'project_id' })
  project!: Project;

  @ManyToOne(() => Employee, {
    nullable: false,
    onDelete: 'NO ACTION',
  })
  @JoinColumn({ name: 'employee_id' })
  employee!: Employee;

  @Column({
    name: 'schedule_date',
    type: 'date',
  })
  scheduleDate!: string;

  @Column({
    name: 'day_type',
    type: 'varchar',
    length: 20,
  })
  dayType!: TeamScheduleDayType;

  @ManyToOne(() => Shift, {
    nullable: true,
    onDelete: 'NO ACTION',
  })
  @JoinColumn({ name: 'login_shift_id' })
  loginShift!: Shift | null;

  @ManyToOne(() => Shift, {
    nullable: true,
    onDelete: 'NO ACTION',
  })
  @JoinColumn({ name: 'logout_shift_id' })
  logoutShift!: Shift | null;

  @Column({
    name: 'logout_date',
    type: 'date',
    nullable: true,
  })
  logoutDate!: string | null;
}
