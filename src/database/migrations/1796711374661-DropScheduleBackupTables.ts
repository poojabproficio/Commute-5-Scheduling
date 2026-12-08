
import { MigrationInterface, QueryRunner } from 'typeorm';

export class DropScheduleBackupTables1796711374661
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Verify all required tables before cleanup.
    await queryRunner.query(`
      IF OBJECT_ID('dbo.employee_schedule', 'U') IS NULL
        THROW 51000, 'Live employee_schedule table does not exist.', 1;

      IF OBJECT_ID('dbo.employee_schedule_backup_20261207', 'U') IS NULL
        THROW 51001, 'employee_schedule backup table is missing.', 1;

      IF OBJECT_ID('dbo.team_schedule_backup_20261207', 'U') IS NULL
        THROW 51002, 'team_schedule backup table is missing.', 1;
    `);

    // 2. Drop only the two backup tables.
    await queryRunner.query(`
      DROP TABLE dbo.employee_schedule_backup_20261207;
      DROP TABLE dbo.team_schedule_backup_20261207;
    `);

    // 3. Verify cleanup.
    await queryRunner.query(`
      IF OBJECT_ID('dbo.employee_schedule_backup_20261207', 'U') IS NOT NULL
        THROW 51003, 'employee_schedule backup table still exists.', 1;

      IF OBJECT_ID('dbo.team_schedule_backup_20261207', 'U') IS NOT NULL
        THROW 51004, 'team_schedule backup table still exists.', 1;

      IF OBJECT_ID('dbo.employee_schedule', 'U') IS NULL
        THROW 51005, 'Live employee_schedule table is missing.', 1;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    throw new Error(
      'This migration cannot be reverted because the backup tables are permanently deleted.',
    );
  }
}
