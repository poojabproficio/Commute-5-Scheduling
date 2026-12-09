
import { MigrationInterface, QueryRunner } from "typeorm";

export class CreateEmployeeScheduleHistory1796815167247
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {

    // 1. Create employee_schedule_history table
    await queryRunner.query(`
      CREATE TABLE dbo.employee_schedule_history (
        history_id BIGINT IDENTITY(1,1) NOT NULL,

        employee_schedule_id INT NOT NULL,

        created_by VARCHAR(100) NOT NULL,
        created_at DATETIME2 NOT NULL,
        deleted_at DATETIME2 NULL,

        employee_id INT NOT NULL,
        login_shift_id INT NOT NULL,
        login_updated_at DATETIME2 NULL,
        login_updated_by INT NULL,

        logout_shift_id INT NULL,
        logout_updated_at DATETIME2 NULL,
        logout_updated_by INT NULL,

        campus_id INT NOT NULL,
        project_id INT NOT NULL,

        login_shift_datetime DATETIME2 NOT NULL,
        logout_shift_datetime DATETIME2 NULL,

        operation_type VARCHAR(10) NOT NULL,
        version_type VARCHAR(3) NOT NULL,
        changed_at DATETIME2(7) NOT NULL,

        CONSTRAINT PK_employee_schedule_history
          PRIMARY KEY (history_id),

        CONSTRAINT CK_employee_schedule_history_operation
          CHECK (operation_type IN ('INSERT', 'UPDATE', 'DELETE')),

        CONSTRAINT CK_employee_schedule_history_version
          CHECK (version_type IN ('OLD', 'NEW'))
      );
    `);

    // 2. Create an index for employee schedule history lookup
    await queryRunner.query(`
      CREATE INDEX IX_employee_schedule_history_schedule_id
      ON dbo.employee_schedule_history
      (employee_schedule_id, changed_at);
    `);

    // 3. Create trigger
    await queryRunner.query(`
      CREATE TRIGGER dbo.trg_employee_schedule_history
      ON dbo.employee_schedule
      AFTER INSERT, UPDATE, DELETE
      AS
      BEGIN
        SET NOCOUNT ON;

        DECLARE @changed_at DATETIME2(7) = SYSUTCDATETIME();

        -- UPDATE: Save both OLD and NEW versions
        IF EXISTS (SELECT 1 FROM inserted)
           AND EXISTS (SELECT 1 FROM deleted)
        BEGIN

          -- Save OLD version
          INSERT INTO dbo.employee_schedule_history (
            employee_schedule_id,
            created_by,
            created_at,
            deleted_at,
            employee_id,
            login_shift_id,
            login_updated_at,
            login_updated_by,
            logout_shift_id,
            logout_updated_at,
            logout_updated_by,
            campus_id,
            project_id,
            login_shift_datetime,
            logout_shift_datetime,
            operation_type,
            version_type,
            changed_at
          )
          SELECT
            d.id,
            d.created_by,
            d.created_at,
            d.deleted_at,
            d.employee_id,
            d.login_shift_id,
            d.login_updated_at,
            d.login_updated_by,
            d.logout_shift_id,
            d.logout_updated_at,
            d.logout_updated_by,
            d.campus_id,
            d.project_id,
            d.login_shift_datetime,
            d.logout_shift_datetime,
            'UPDATE',
            'OLD',
            @changed_at
          FROM deleted d;

          -- Save NEW version
          INSERT INTO dbo.employee_schedule_history (
            employee_schedule_id,
            created_by,
            created_at,
            deleted_at,
            employee_id,
            login_shift_id,
            login_updated_at,
            login_updated_by,
            logout_shift_id,
            logout_updated_at,
            logout_updated_by,
            campus_id,
            project_id,
            login_shift_datetime,
            logout_shift_datetime,
            operation_type,
            version_type,
            changed_at
          )
          SELECT
            i.id,
            i.created_by,
            i.created_at,
            i.deleted_at,
            i.employee_id,
            i.login_shift_id,
            i.login_updated_at,
            i.login_updated_by,
            i.logout_shift_id,
            i.logout_updated_at,
            i.logout_updated_by,
            i.campus_id,
            i.project_id,
            i.login_shift_datetime,
            i.logout_shift_datetime,
            'UPDATE',
            'NEW',
            @changed_at
          FROM inserted i;

        END

        -- INSERT: Save NEW version
        ELSE IF EXISTS (SELECT 1 FROM inserted)
        BEGIN

          INSERT INTO dbo.employee_schedule_history (
            employee_schedule_id,
            created_by,
            created_at,
            deleted_at,
            employee_id,
            login_shift_id,
            login_updated_at,
            login_updated_by,
            logout_shift_id,
            logout_updated_at,
            logout_updated_by,
            campus_id,
            project_id,
            login_shift_datetime,
            logout_shift_datetime,
            operation_type,
            version_type,
            changed_at
          )
          SELECT
            i.id,
            i.created_by,
            i.created_at,
            i.deleted_at,
            i.employee_id,
            i.login_shift_id,
            i.login_updated_at,
            i.login_updated_by,
            i.logout_shift_id,
            i.logout_updated_at,
            i.logout_updated_by,
            i.campus_id,
            i.project_id,
            i.login_shift_datetime,
            i.logout_shift_datetime,
            'INSERT',
            'NEW',
            @changed_at
          FROM inserted i;

        END

        -- DELETE: Save OLD version
        ELSE IF EXISTS (SELECT 1 FROM deleted)
        BEGIN

          INSERT INTO dbo.employee_schedule_history (
            employee_schedule_id,
            created_by,
            created_at,
            deleted_at,
            employee_id,
            login_shift_id,
            login_updated_at,
            login_updated_by,
            logout_shift_id,
            logout_updated_at,
            logout_updated_by,
            campus_id,
            project_id,
            login_shift_datetime,
            logout_shift_datetime,
            operation_type,
            version_type,
            changed_at
          )
          SELECT
            d.id,
            d.created_by,
            d.created_at,
            d.deleted_at,
            d.employee_id,
            d.login_shift_id,
            d.login_updated_at,
            d.login_updated_by,
            d.logout_shift_id,
            d.logout_updated_at,
            d.logout_updated_by,
            d.campus_id,
            d.project_id,
            d.login_shift_datetime,
            d.logout_shift_datetime,
            'DELETE',
            'OLD',
            @changed_at
          FROM deleted d;

        END
      END;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {

    // Remove trigger first
    await queryRunner.query(`
      DROP TRIGGER IF EXISTS dbo.trg_employee_schedule_history;
    `);

    // Remove history table
    await queryRunner.query(`
      DROP TABLE IF EXISTS dbo.employee_schedule_history;
    `);
  }
}
