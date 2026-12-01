
import {
  Entity,
  Column,
  ManyToOne,
  JoinColumn,
  Index,
} from 'typeorm';

import { BaseAuditEntity } from '../../common/entities/base.audit.entity.js';
import { User } from '../../user/entities/user.entity.js';
import { Campus } from '../../campus/entities/campus.entity.js';
import { Employee } from '../../Employee/entities/employee.entity.js';

@Entity('user_employee_mapping')
@Index(
  'UQ_user_employee_mapping_user_campus',
  ['user', 'campus'],
  {
    unique: true,
    where: 'deleted_at IS NULL',
  },
)
export class UserEmployeeMapping extends BaseAuditEntity {
  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @ManyToOne(() => Campus, { nullable: false })
  @JoinColumn({ name: 'campus_id' })
  campus!: Campus;

  @ManyToOne(() => Employee, { nullable: false })
  @JoinColumn({ name: 'employee_id' })
  employee!: Employee;
}
