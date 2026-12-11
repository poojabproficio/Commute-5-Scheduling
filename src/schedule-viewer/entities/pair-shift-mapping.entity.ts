
import {
  Entity,
  Column,
  ManyToOne,
  JoinColumn,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';

import { Campus } from '../../campus/entities/campus.entity.js';

@Entity('pair_shift_mapping')
@Index(
  'UQ_pair_shift_mapping_campus_login_shift',
  ['campus', 'loginShiftTime'],
  {
    unique: true,
    where: 'deleted_at IS NULL',
  },
)
export class PairShiftMapping {
  @PrimaryGeneratedColumn()
  id!: number;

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

  // Campus-wide LOGIN time
  @Column({
    name: 'login_shift_time',
    type: 'time',
    precision: 0,
  })
loginShiftTime!: string | Date;

  // Corresponding campus-wide LOGOUT time
  @Column({
    name: 'corresponding_logout_shift_time',
    type: 'time',
    precision: 0,
  })
correspondingLogoutShiftTime!: string | Date;
}
