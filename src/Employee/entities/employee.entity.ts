
import {
  Entity,
  Column,
  ManyToOne,
  JoinColumn,
} from 'typeorm';

import { BaseAuditEntity } from '../../common/entities/base.audit.entity.js';
import { Campus } from '../../campus/entities/campus.entity.js';

@Entity('Employee')
export class Employee extends BaseAuditEntity {
  @ManyToOne(() => Campus, {
    nullable: false,
  })
  @JoinColumn({ name: 'campus_id' })
  campus!: Campus;
  @Column({
    name: 'email',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  email!: string | null;
  @Column({
    name: 'employeeName',
    type: 'varchar',
    length: 150,
  })
  employeeName!: string;

  @Column({
    name: 'project_id',
    type: 'int',
  })
  projectId!: number;


  @Column({ name: 'tokenVersion', type: 'int', default: 0 })
  tokenVersion!: number;
  @Column({
    name: 'employeeId',
    type: 'varchar',
    length: 50,
  })
  employeeId!: string;

}
