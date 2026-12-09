
import { MigrationInterface, QueryRunner } from 'typeorm';

export class RemoveScheduleDateAndPairMappingAuditColumns1796729058345
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Remove indexes that depend on schedule_date.
    await queryRunner.query(`
      DROP INDEX IF EXISTS UQ_employee_schedule_employee_schedule_date
      ON dbo.employee_schedule;

      DROP INDEX IF EXISTS IX_employee_schedule_campus_date
      ON dbo.employee_schedule;

      DROP INDEX IF EXISTS IX_employee_schedule_project_date
      ON dbo.employee_schedule;
    `);

    // 2. Remove the computed schedule_date column.
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      DROP COLUMN schedule_date;
    `);

    // 3. Drop the default constraint before dropping updated_at.
    await queryRunner.query(`
      ALTER TABLE dbo.pair_shift_mapping
      DROP CONSTRAINT DF_pair_shift_mapping_updated_at;
    `);

    // 4. Remove updated_by and updated_at.
    await queryRunner.query(`
      ALTER TABLE dbo.pair_shift_mapping
      DROP COLUMN updated_by, updated_at;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 1. Restore pair_shift_mapping audit columns.
    await queryRunner.query(`
      ALTER TABLE dbo.pair_shift_mapping
      ADD
        updated_by VARCHAR(100) NULL,
        updated_at DATETIME2(7) NOT NULL
          CONSTRAINT DF_pair_shift_mapping_updated_at
          DEFAULT GETDATE();
    `);

    // 2. Restore computed schedule_date.
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      ADD schedule_date AS
        CONVERT(date, login_shift_datetime) PERSISTED;
    `);

    // 3. Restore employee_schedule indexes.
    await queryRunner.query(`
      CREATE INDEX IX_employee_schedule_campus_date
      ON dbo.employee_schedule (campus_id, schedule_date);

      CREATE INDEX IX_employee_schedule_project_date
      ON dbo.employee_schedule (project_id, schedule_date);

      CREATE UNIQUE INDEX UQ_employee_schedule_employee_schedule_date
      ON dbo.employee_schedule (employee_id, schedule_date)
      WHERE deleted_at IS NULL;
    `);
  }
}
