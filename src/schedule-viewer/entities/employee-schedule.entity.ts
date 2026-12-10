
import {
  Entity,
  Column,
  ManyToOne,
  JoinColumn,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { Employee } from '../../Employee/entities/employee.entity.js';
import { Campus } from '../../campus/entities/campus.entity.js';

@Entity('employee_schedule')
export class EmployeeSchedule {
  @PrimaryGeneratedColumn()
  id!: number;

  // Employee code of the person who created the schedule
  @Column({
    name: 'created_by',
    type: 'varchar',
    length: 100,
  })
  createdBy!: string;

  @Column({
    name: 'created_at',
    type: 'datetime2',
    precision: 7,
    default: () => 'GETDATE()',
  })
  createdAt!: Date;

  @Column({
    name: 'deleted_at',
    type: 'datetime2',
    precision: 7,
    nullable: true,
  })
  deletedAt!: Date | null;

  @ManyToOne(() => Campus, { nullable: false })
  @JoinColumn({ name: 'campus_id' })
  campus!: Campus;

  @ManyToOne(() => Employee, { nullable: false })
  @JoinColumn({ name: 'employee_id' })
  employee!: Employee;

  // Calendar day this row belongs to
  @Column({ name: 'schedule_date', type: 'date' })
  scheduleDate!: string;

  // LOGIN SIDE
  @Column({
    name: 'login_shift_datetime',
    type: 'datetime2',
    precision: 0,
    nullable: true,
  })
  loginShiftDatetime!: Date | null;

  @Column({
    name: 'login_updated_at',
    type: 'datetime2',
    precision: 7,
    nullable: true,
  })
  loginUpdatedAt!: Date | null;

  @Column({
    name: 'login_updated_by',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  loginUpdatedBy!: string | null;

  // LOGOUT SIDE
  @Column({
    name: 'logout_shift_datetime',
    type: 'datetime2',
    precision: 0,
    nullable: true,
  })
  logoutShiftDatetime!: Date | null;

  @Column({
    name: 'logout_updated_at',
    type: 'datetime2',
    precision: 7,
    nullable: true,
  })
  logoutUpdatedAt!: Date | null;

  @Column({
    name: 'logout_updated_by',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  logoutUpdatedBy!: string | null;
}
