import {
  Entity,
  Column,
  ManyToOne,
  JoinColumn,
} from 'typeorm';

import { BaseAuditEntity } from '../../common/entities/base.audit.entity.js';
import { Campus } from '../../campus/entities/campus.entity.js';

@Entity('Project')
export class Project extends BaseAuditEntity {
  @ManyToOne(() => Campus, { nullable: false })
  @JoinColumn({ name: 'campus_id' })
  campus!: Campus;

  @Column({
    name: 'project_name',
    type: 'varchar',
    length: 150,
  })
  projectName!: string;
}