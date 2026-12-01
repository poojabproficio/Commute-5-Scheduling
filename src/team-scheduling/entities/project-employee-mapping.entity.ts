import {
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  Column,
} from 'typeorm';

import { BaseAuditEntity } from '../../common/entities/base.audit.entity.js';

import { Campus } from '../../campus/entities/campus.entity.js';

import { Project } from './project.entity.js';

import { ProjectEmployeeMappingType } from '../enums/project-employee-mapping-type.enum.js';
import { Employee } from '../../Employee/entities/employee.entity.js';

@Entity('ProjectEmployeeMapping')
@Index(
  'UQ_ProjectEmployeeMapping_Campus_Project_Employee_Type',
  ['campus', 'project', 'employee', 'mappingType'],
  {
    unique: true,
    where: 'deleted_at IS NULL',
  },
)
export class ProjectEmployeeMapping extends BaseAuditEntity {
  @ManyToOne(() => Campus, {
    nullable: false,
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'campus_id' })
  campus!: Campus;

  @ManyToOne(() => Project, {
    nullable: false,
    onDelete: 'CASCADE',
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
    name: 'mapping_type',
    type: 'varchar',
    length: 20,
  })
  mappingType!: ProjectEmployeeMappingType;
}