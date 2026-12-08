
import { MigrationInterface, QueryRunner } from 'typeorm';

export class UnifyEmployeeScheduleTables1796641670627
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    // --------------------------------------------------
    // 1. Validate existing database structure
    // --------------------------------------------------
    await queryRunner.query(`
      IF OBJECT_ID('dbo.employee_schedule', 'U') IS NULL
        THROW 51000, 'employee_schedule table does not exist.', 1;

      IF OBJECT_ID('dbo.team_schedule', 'U') IS NULL
        THROW 51001, 'team_schedule table does not exist.', 1;

      IF OBJECT_ID('dbo.Campus', 'U') IS NULL
        THROW 51002, 'Campus table does not exist.', 1;

      IF OBJECT_ID('dbo.Project', 'U') IS NULL
        THROW 51003, 'Project table does not exist.', 1;

      IF OBJECT_ID('dbo.employee_schedule_backup_20261207', 'U') IS NOT NULL
        THROW 51004, 'employee_schedule backup already exists.', 1;

      IF OBJECT_ID('dbo.team_schedule_backup_20261207', 'U') IS NOT NULL
        THROW 51005, 'team_schedule backup already exists.', 1;

      IF COL_LENGTH('dbo.employee_schedule', 'login_date') IS NULL
         OR COL_LENGTH('dbo.employee_schedule', 'schedule_date') IS NOT NULL
        THROW 51006, 'Unexpected employee_schedule date column structure.', 1;

      IF COL_LENGTH('dbo.employee_schedule', 'campus_id') IS NOT NULL
         OR COL_LENGTH('dbo.employee_schedule', 'project_id') IS NOT NULL
        THROW 51007, 'campus_id or project_id already exists.', 1;

      IF NOT EXISTS (
        SELECT 1
        FROM sys.indexes
        WHERE object_id = OBJECT_ID('dbo.employee_schedule')
          AND name = 'UQ_employee_schedule_employee_login_date'
          AND is_disabled = 0
      )
        THROW 51008, 'Original employee/date unique index was not found or is disabled.', 1;

      IF NOT EXISTS (
        SELECT 1
        FROM sys.check_constraints
        WHERE parent_object_id = OBJECT_ID('dbo.employee_schedule')
          AND name = 'CK_employee_schedule_logout_date'
          AND is_disabled = 0
          AND is_not_trusted = 0
      )
        THROW 51009, 'Original logout-date constraint is missing, disabled or untrusted.', 1;

      IF EXISTS (
        SELECT 1
        FROM sys.foreign_keys
        WHERE referenced_object_id = OBJECT_ID('dbo.employee_schedule')
      )
        THROW 51010, 'Another table references employee_schedule. Review dependencies first.', 1;

      IF EXISTS (
        SELECT 1
        FROM sys.triggers
        WHERE parent_id = OBJECT_ID('dbo.employee_schedule')
          AND is_disabled = 0
      )
        THROW 51011, 'An enabled trigger exists on employee_schedule. Review it before migration.', 1;

      IF EXISTS (
        SELECT 1
        FROM sys.triggers
        WHERE parent_id = OBJECT_ID('dbo.team_schedule')
          AND is_disabled = 0
      )
        THROW 51012, 'An enabled trigger exists on team_schedule. Review it before migration.', 1;

      IF EXISTS (
        SELECT 1
        FROM sys.check_constraints
        WHERE parent_object_id = OBJECT_ID('dbo.employee_schedule')
          AND is_disabled = 1
      )
        THROW 51013, 'A disabled employee_schedule check constraint exists.', 1;

      IF EXISTS (
        SELECT 1
        FROM sys.check_constraints
        WHERE parent_object_id = OBJECT_ID('dbo.employee_schedule')
          AND is_not_trusted = 1
      )
        THROW 51014, 'An untrusted employee_schedule check constraint exists.', 1;
    `);

    // --------------------------------------------------
    // 2. Back up both tables
    // Includes active and soft-deleted records.
    // --------------------------------------------------
    await queryRunner.query(`
      SELECT *
      INTO dbo.employee_schedule_backup_20261207
      FROM dbo.employee_schedule;

      SELECT *
      INTO dbo.team_schedule_backup_20261207
      FROM dbo.team_schedule;
    `);

    // --------------------------------------------------
    // 3. Verify backup row counts
    // --------------------------------------------------
    await queryRunner.query(`
      IF (
        SELECT COUNT_BIG(*)
        FROM dbo.employee_schedule
      ) <> (
        SELECT COUNT_BIG(*)
        FROM dbo.employee_schedule_backup_20261207
      )
        THROW 51015, 'employee_schedule backup verification failed.', 1;

      IF (
        SELECT COUNT_BIG(*)
        FROM dbo.team_schedule
      ) <> (
        SELECT COUNT_BIG(*)
        FROM dbo.team_schedule_backup_20261207
      )
        THROW 51016, 'team_schedule backup verification failed.', 1;
    `);

    // --------------------------------------------------
    // 4. Delete dummy records from both tables
    // --------------------------------------------------
    await queryRunner.query(`
      DELETE FROM dbo.employee_schedule;
      DELETE FROM dbo.team_schedule;
    `);

    // --------------------------------------------------
    // 5. Verify both tables are empty
    // --------------------------------------------------
    await queryRunner.query(`
      IF EXISTS (SELECT 1 FROM dbo.employee_schedule)
        THROW 51017, 'employee_schedule still contains records.', 1;

      IF EXISTS (SELECT 1 FROM dbo.team_schedule)
        THROW 51018, 'team_schedule still contains records.', 1;
    `);

    // --------------------------------------------------
    // 6. Drop the old employee/date unique index
    // --------------------------------------------------
    await queryRunner.query(`
      DROP INDEX UQ_employee_schedule_employee_login_date
      ON dbo.employee_schedule;
    `);

    // --------------------------------------------------
    // 7. Drop the old logout-date constraint
    // --------------------------------------------------
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      DROP CONSTRAINT CK_employee_schedule_logout_date;
    `);

    // --------------------------------------------------
    // 8. Rename login_date to schedule_date
    // --------------------------------------------------
    await queryRunner.query(`
      EXEC sys.sp_rename
        N'dbo.employee_schedule.login_date',
        N'schedule_date',
        N'COLUMN';
    `);

    // --------------------------------------------------
    // 9. Add campus_id and project_id
    // The table is verified empty before adding NOT NULL.
    // --------------------------------------------------
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      ADD
        campus_id INT NOT NULL,
        project_id INT NOT NULL;
    `);

    // --------------------------------------------------
    // 10. Add Campus and Project foreign keys
    // --------------------------------------------------
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      ADD CONSTRAINT FK_employee_schedule_Campus
      FOREIGN KEY (campus_id)
      REFERENCES dbo.Campus(id);

      ALTER TABLE dbo.employee_schedule
      ADD CONSTRAINT FK_employee_schedule_Project
      FOREIGN KEY (project_id)
      REFERENCES dbo.Project(id);
    `);

    // --------------------------------------------------
    // 11. Recreate logout-date constraint
    // --------------------------------------------------
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      ADD CONSTRAINT CK_employee_schedule_logout_date
      CHECK (
        logout_date IS NULL
        OR DATEDIFF(DAY, schedule_date, logout_date) IN (0, 1)
      );
    `);

    // --------------------------------------------------
    // 12. Create unique active employee/date index
    // --------------------------------------------------
    await queryRunner.query(`
      CREATE UNIQUE INDEX UQ_employee_schedule_employee_schedule_date
      ON dbo.employee_schedule(employee_id, schedule_date)
      WHERE deleted_at IS NULL;
    `);

    // --------------------------------------------------
    // 13. Create supporting indexes
    // --------------------------------------------------
    await queryRunner.query(`
      CREATE INDEX IX_employee_schedule_campus_date
      ON dbo.employee_schedule(campus_id, schedule_date)
      WHERE deleted_at IS NULL;

      CREATE INDEX IX_employee_schedule_project_date
      ON dbo.employee_schedule(project_id, schedule_date)
      WHERE deleted_at IS NULL;
    `);

    // --------------------------------------------------
    // 14. Final verification
    // --------------------------------------------------
    await queryRunner.query(`
      -- Required columns
      IF COL_LENGTH('dbo.employee_schedule', 'schedule_date') IS NULL
         OR COL_LENGTH('dbo.employee_schedule', 'campus_id') IS NULL
         OR COL_LENGTH('dbo.employee_schedule', 'project_id') IS NULL
        THROW 51019, 'Required shared schedule columns are missing.', 1;

      -- No old date column
      IF COL_LENGTH('dbo.employee_schedule', 'login_date') IS NOT NULL
        THROW 51020, 'Old login_date column still exists.', 1;

      -- New Campus foreign key
      IF NOT EXISTS (
        SELECT 1
        FROM sys.foreign_keys
        WHERE parent_object_id = OBJECT_ID('dbo.employee_schedule')
          AND name = 'FK_employee_schedule_Campus'
          AND is_disabled = 0
          AND is_not_trusted = 0
      )
        THROW 51021, 'Campus foreign key verification failed.', 1;

      -- New Project foreign key
      IF NOT EXISTS (
        SELECT 1
        FROM sys.foreign_keys
        WHERE parent_object_id = OBJECT_ID('dbo.employee_schedule')
          AND name = 'FK_employee_schedule_Project'
          AND is_disabled = 0
          AND is_not_trusted = 0
      )
        THROW 51022, 'Project foreign key verification failed.', 1;

      -- New logout-date constraint
      IF NOT EXISTS (
        SELECT 1
        FROM sys.check_constraints
        WHERE parent_object_id = OBJECT_ID('dbo.employee_schedule')
          AND name = 'CK_employee_schedule_logout_date'
          AND is_disabled = 0
          AND is_not_trusted = 0
      )
        THROW 51023, 'New logout-date constraint verification failed.', 1;

      -- New unique index
      IF NOT EXISTS (
        SELECT 1
        FROM sys.indexes
        WHERE object_id = OBJECT_ID('dbo.employee_schedule')
          AND name = 'UQ_employee_schedule_employee_schedule_date'
          AND is_unique = 1
          AND has_filter = 1
          AND is_disabled = 0
      )
        THROW 51024, 'New employee/date unique index verification failed.', 1;

      -- Supporting indexes
      IF NOT EXISTS (
        SELECT 1
        FROM sys.indexes
        WHERE object_id = OBJECT_ID('dbo.employee_schedule')
          AND name = 'IX_employee_schedule_campus_date'
          AND is_disabled = 0
      )
        THROW 51025, 'Campus/date index verification failed.', 1;

      IF NOT EXISTS (
        SELECT 1
        FROM sys.indexes
        WHERE object_id = OBJECT_ID('dbo.employee_schedule')
          AND name = 'IX_employee_schedule_project_date'
          AND is_disabled = 0
      )
        THROW 51026, 'Project/date index verification failed.', 1;

      -- Existing login/logout validation constraints
      IF (
        SELECT COUNT(*)
        FROM sys.check_constraints
        WHERE parent_object_id = OBJECT_ID('dbo.employee_schedule')
          AND name IN (
            'CK_employee_schedule_at_least_one_shift',
            'CK_employee_schedule_login_source',
            'CK_employee_schedule_login_status',
            'CK_employee_schedule_logout_source',
            'CK_employee_schedule_logout_status'
          )
          AND is_disabled = 0
          AND is_not_trusted = 0
      ) <> 5
        THROW 51027, 'One or more existing login/logout validation constraints are missing or invalid.', 1;

      -- The original data tables must remain empty.
      IF EXISTS (SELECT 1 FROM dbo.employee_schedule)
        THROW 51028, 'employee_schedule is not empty after migration.', 1;

      IF EXISTS (SELECT 1 FROM dbo.team_schedule)
        THROW 51029, 'team_schedule is not empty after migration.', 1;

      -- Backups must still exist.
      IF OBJECT_ID('dbo.employee_schedule_backup_20261207', 'U') IS NULL
        THROW 51030, 'employee_schedule backup is missing.', 1;

      IF OBJECT_ID('dbo.team_schedule_backup_20261207', 'U') IS NULL
        THROW 51031, 'team_schedule backup is missing.', 1;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // --------------------------------------------------
    // 1. Verify both backups exist
    // --------------------------------------------------
    await queryRunner.query(`
      IF OBJECT_ID('dbo.employee_schedule_backup_20261207', 'U') IS NULL
        THROW 51040, 'employee_schedule backup is missing.', 1;

      IF OBJECT_ID('dbo.team_schedule_backup_20261207', 'U') IS NULL
        THROW 51041, 'team_schedule backup is missing.', 1;

      IF COL_LENGTH('dbo.employee_schedule', 'schedule_date') IS NULL
         OR COL_LENGTH('dbo.employee_schedule', 'campus_id') IS NULL
         OR COL_LENGTH('dbo.employee_schedule', 'project_id') IS NULL
        THROW 51042, 'Shared employee_schedule structure was not found.', 1;
    `);

    // --------------------------------------------------
    // 2. Do not overwrite records created after migration
    // --------------------------------------------------
    await queryRunner.query(`
      IF EXISTS (SELECT 1 FROM dbo.employee_schedule)
        THROW 51043, 'employee_schedule contains new records. Rollback stopped.', 1;

      IF EXISTS (SELECT 1 FROM dbo.team_schedule)
        THROW 51044, 'team_schedule contains new records. Rollback stopped.', 1;
    `);

    // --------------------------------------------------
    // 3. Verify new indexes and constraints exist
    // --------------------------------------------------
    await queryRunner.query(`
      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE object_id = OBJECT_ID('dbo.employee_schedule')
          AND name = 'UQ_employee_schedule_employee_schedule_date'
      )
        THROW 51045, 'New employee/date index is missing.', 1;

      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE object_id = OBJECT_ID('dbo.employee_schedule')
          AND name = 'IX_employee_schedule_campus_date'
      )
        THROW 51046, 'Campus/date index is missing.', 1;

      IF NOT EXISTS (
        SELECT 1 FROM sys.indexes
        WHERE object_id = OBJECT_ID('dbo.employee_schedule')
          AND name = 'IX_employee_schedule_project_date'
      )
        THROW 51047, 'Project/date index is missing.', 1;

      IF NOT EXISTS (
        SELECT 1 FROM sys.foreign_keys
        WHERE parent_object_id = OBJECT_ID('dbo.employee_schedule')
          AND name = 'FK_employee_schedule_Campus'
      )
        THROW 51048, 'Campus foreign key is missing.', 1;

      IF NOT EXISTS (
        SELECT 1 FROM sys.foreign_keys
        WHERE parent_object_id = OBJECT_ID('dbo.employee_schedule')
          AND name = 'FK_employee_schedule_Project'
      )
        THROW 51049, 'Project foreign key is missing.', 1;
    `);

    // --------------------------------------------------
    // 4. Drop indexes created by up()
    // --------------------------------------------------
    await queryRunner.query(`
      DROP INDEX UQ_employee_schedule_employee_schedule_date
      ON dbo.employee_schedule;

      DROP INDEX IX_employee_schedule_campus_date
      ON dbo.employee_schedule;

      DROP INDEX IX_employee_schedule_project_date
      ON dbo.employee_schedule;
    `);

    // --------------------------------------------------
    // 5. Drop new foreign keys
    // --------------------------------------------------
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      DROP CONSTRAINT FK_employee_schedule_Campus;

      ALTER TABLE dbo.employee_schedule
      DROP CONSTRAINT FK_employee_schedule_Project;
    `);

    // --------------------------------------------------
    // 6. Drop new logout-date constraint
    // --------------------------------------------------
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      DROP CONSTRAINT CK_employee_schedule_logout_date;
    `);

    // --------------------------------------------------
    // 7. Remove newly added columns
    // --------------------------------------------------
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      DROP COLUMN campus_id, project_id;
    `);

    // --------------------------------------------------
    // 8. Restore original date column name
    // --------------------------------------------------
    await queryRunner.query(`
      EXEC sys.sp_rename
        N'dbo.employee_schedule.schedule_date',
        N'login_date',
        N'COLUMN';
    `);

    // --------------------------------------------------
    // 9. Restore original logout-date constraint
    // --------------------------------------------------
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      ADD CONSTRAINT CK_employee_schedule_logout_date
      CHECK (
        logout_date IS NULL
        OR DATEDIFF(DAY, login_date, logout_date) IN (0, 1)
      );
    `);

    // --------------------------------------------------
    // 10. Restore original unique index
    // --------------------------------------------------
    await queryRunner.query(`
      CREATE UNIQUE INDEX UQ_employee_schedule_employee_login_date
      ON dbo.employee_schedule(employee_id, login_date)
      WHERE deleted_at IS NULL;
    `);

    // --------------------------------------------------
    // 11. Restore employee_schedule records
    // --------------------------------------------------
    await queryRunner.query(`
      BEGIN TRY
        IF EXISTS (
          SELECT 1
          FROM sys.identity_columns
          WHERE object_id = OBJECT_ID('dbo.employee_schedule')
            AND name = 'id'
        )
          SET IDENTITY_INSERT dbo.employee_schedule ON;

        INSERT INTO dbo.employee_schedule (
          id,
          created_by,
          updated_by,
          created_at,
          updated_at,
          deleted_at,
          employee_id,
          login_date,
          login_shift_id,
          login_status,
          login_source,
          login_updated_at,
          login_updated_by,
          login_override_reason,
          logout_date,
          logout_shift_id,
          logout_status,
          logout_source,
          logout_updated_at,
          logout_updated_by,
          logout_override_reason
        )
        SELECT
          id,
          created_by,
          updated_by,
          created_at,
          updated_at,
          deleted_at,
          employee_id,
          login_date,
          login_shift_id,
          login_status,
          login_source,
          login_updated_at,
          login_updated_by,
          login_override_reason,
          logout_date,
          logout_shift_id,
          logout_status,
          logout_source,
          logout_updated_at,
          logout_updated_by,
          logout_override_reason
        FROM dbo.employee_schedule_backup_20261207;

        IF EXISTS (
          SELECT 1
          FROM sys.identity_columns
          WHERE object_id = OBJECT_ID('dbo.employee_schedule')
            AND name = 'id'
        )
          SET IDENTITY_INSERT dbo.employee_schedule OFF;
      END TRY
      BEGIN CATCH
        IF EXISTS (
          SELECT 1
          FROM sys.identity_columns
          WHERE object_id = OBJECT_ID('dbo.employee_schedule')
            AND name = 'id'
        )
          SET IDENTITY_INSERT dbo.employee_schedule OFF;

        THROW;
      END CATCH;
    `);

    // --------------------------------------------------
    // 12. Restore team_schedule records
    // Its original schema, indexes, foreign keys and
    // check constraints were not changed by up().
    // --------------------------------------------------
    await queryRunner.query(`
      BEGIN TRY
        SET IDENTITY_INSERT dbo.team_schedule ON;

        INSERT INTO dbo.team_schedule (
          id,
          campus_id,
          project_id,
          employee_id,
          schedule_date,
          day_type,
          login_shift_id,
          logout_shift_id,
          logout_date,
          created_by,
          updated_by,
          created_at,
          updated_at,
          deleted_at
        )
        SELECT
          id,
          campus_id,
          project_id,
          employee_id,
          schedule_date,
          day_type,
          login_shift_id,
          logout_shift_id,
          logout_date,
          created_by,
          updated_by,
          created_at,
          updated_at,
          deleted_at
        FROM dbo.team_schedule_backup_20261207;

        SET IDENTITY_INSERT dbo.team_schedule OFF;
      END TRY
      BEGIN CATCH
        SET IDENTITY_INSERT dbo.team_schedule OFF;
        THROW;
      END CATCH;
    `);

    // --------------------------------------------------
    // 13. Verify restored record counts
    // --------------------------------------------------
    await queryRunner.query(`
      IF (
        SELECT COUNT_BIG(*)
        FROM dbo.employee_schedule
      ) <> (
        SELECT COUNT_BIG(*)
        FROM dbo.employee_schedule_backup_20261207
      )
        THROW 51050, 'employee_schedule restoration failed.', 1;

      IF (
        SELECT COUNT_BIG(*)
        FROM dbo.team_schedule
      ) <> (
        SELECT COUNT_BIG(*)
        FROM dbo.team_schedule_backup_20261207
      )
        THROW 51051, 'team_schedule restoration failed.', 1;
    `);

    // --------------------------------------------------
    // 14. Remove backups only after successful restoration
    // --------------------------------------------------
    await queryRunner.query(`
      DROP TABLE dbo.employee_schedule_backup_20261207;
      DROP TABLE dbo.team_schedule_backup_20261207;
    `);
  }
}
