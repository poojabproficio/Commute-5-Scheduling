
import { MigrationInterface, QueryRunner } from 'typeorm';

export class RemoveShiftIdsFromEmployeeScheduleHistory1796884767840
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Update the trigger.
    // The main employee_schedule table no longer contains
    // login_shift_id, logout_shift_id, or project_id.

    await queryRunner.query(`
      CREATE OR ALTER TRIGGER dbo.trg_employee_schedule_history
      ON dbo.employee_schedule
      AFTER INSERT, UPDATE, DELETE
      AS
      BEGIN
          SET NOCOUNT ON;

          IF NOT EXISTS (SELECT 1 FROM inserted)
             AND NOT EXISTS (SELECT 1 FROM deleted)
              RETURN;

          DECLARE @changed_at DATETIME2(7) = SYSUTCDATETIME();

          -- UPDATE
          INSERT INTO dbo.employee_schedule_history
          (
              employee_schedule_id,
              created_by,
              created_at,
              deleted_at,
              employee_id,
              schedule_date,
              login_shift_datetime,
              login_updated_at,
              login_updated_by,
              logout_shift_datetime,
              logout_updated_at,
              logout_updated_by,
              campus_id,
              operation_type,
              changed_at
          )
          SELECT
              i.id,
              i.created_by,
              i.created_at,
              i.deleted_at,
              i.employee_id,
              i.schedule_date,
              i.login_shift_datetime,
              i.login_updated_at,
              i.login_updated_by,
              i.logout_shift_datetime,
              i.logout_updated_at,
              i.logout_updated_by,
              i.campus_id,
              'UPDATE',
              @changed_at
          FROM inserted i
          INNER JOIN deleted d ON d.id = i.id;

          -- INSERT
          INSERT INTO dbo.employee_schedule_history
          (
              employee_schedule_id,
              created_by,
              created_at,
              deleted_at,
              employee_id,
              schedule_date,
              login_shift_datetime,
              login_updated_at,
              login_updated_by,
              logout_shift_datetime,
              logout_updated_at,
              logout_updated_by,
              campus_id,
              operation_type,
              changed_at
          )
          SELECT
              i.id,
              i.created_by,
              i.created_at,
              i.deleted_at,
              i.employee_id,
              i.schedule_date,
              i.login_shift_datetime,
              i.login_updated_at,
              i.login_updated_by,
              i.logout_shift_datetime,
              i.logout_updated_at,
              i.logout_updated_by,
              i.campus_id,
              'INSERT',
              @changed_at
          FROM inserted i
          WHERE NOT EXISTS (
              SELECT 1
              FROM deleted d
              WHERE d.id = i.id
          );

          -- DELETE
          INSERT INTO dbo.employee_schedule_history
          (
              employee_schedule_id,
              created_by,
              created_at,
              deleted_at,
              employee_id,
              schedule_date,
              login_shift_datetime,
              login_updated_at,
              login_updated_by,
              logout_shift_datetime,
              logout_updated_at,
              logout_updated_by,
              campus_id,
              operation_type,
              changed_at
          )
          SELECT
              d.id,
              d.created_by,
              d.created_at,
              d.deleted_at,
              d.employee_id,
              d.schedule_date,
              d.login_shift_datetime,
              d.login_updated_at,
              d.login_updated_by,
              d.logout_shift_datetime,
              d.logout_updated_at,
              d.logout_updated_by,
              d.campus_id,
              'DELETE',
              @changed_at
          FROM deleted d
          WHERE NOT EXISTS (
              SELECT 1
              FROM inserted i
              WHERE i.id = d.id
          );
      END;
    `);

    // 2. Remove the five columns from the history table.
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule_history
      DROP COLUMN
          login_shift_id,
          logout_shift_id,
          project_id,
          old_login_shift_id,
          old_logout_shift_id;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 1. Restore the five history columns.
    // Existing history rows will have NULL in these columns.
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule_history
      ADD
          login_shift_id INT NULL,
          logout_shift_id INT NULL,
          project_id INT NULL,
          old_login_shift_id INT NULL,
          old_logout_shift_id INT NULL;
    `);

    // 2. Restore the trigger compatible with the current
    // employee_schedule table.
    // The main table no longer contains the removed columns,
    // so the restored history columns remain NULL for new records.

    await queryRunner.query(`
      CREATE OR ALTER TRIGGER dbo.trg_employee_schedule_history
      ON dbo.employee_schedule
      AFTER INSERT, UPDATE, DELETE
      AS
      BEGIN
          SET NOCOUNT ON;

          IF NOT EXISTS (SELECT 1 FROM inserted)
             AND NOT EXISTS (SELECT 1 FROM deleted)
              RETURN;

          DECLARE @changed_at DATETIME2(7) = SYSUTCDATETIME();

          -- UPDATE
          INSERT INTO dbo.employee_schedule_history
          (
              employee_schedule_id, created_by, created_at, deleted_at,
              employee_id, schedule_date,
              login_shift_id, old_login_shift_id, login_shift_datetime,
              login_updated_at, login_updated_by,
              logout_shift_id, old_logout_shift_id, logout_shift_datetime,
              logout_updated_at, logout_updated_by,
              campus_id, project_id, operation_type, changed_at
          )
          SELECT
              i.id, i.created_by, i.created_at, i.deleted_at,
              i.employee_id, i.schedule_date,
              NULL, NULL, i.login_shift_datetime,
              i.login_updated_at, i.login_updated_by,
              NULL, NULL, i.logout_shift_datetime,
              i.logout_updated_at, i.logout_updated_by,
              i.campus_id, NULL, 'UPDATE', @changed_at
          FROM inserted i
          INNER JOIN deleted d ON d.id = i.id;

          -- INSERT
          INSERT INTO dbo.employee_schedule_history
          (
              employee_schedule_id, created_by, created_at, deleted_at,
              employee_id, schedule_date,
              login_shift_id, old_login_shift_id, login_shift_datetime,
              login_updated_at, login_updated_by,
              logout_shift_id, old_logout_shift_id, logout_shift_datetime,
              logout_updated_at, logout_updated_by,
              campus_id, project_id, operation_type, changed_at
          )
          SELECT
              i.id, i.created_by, i.created_at, i.deleted_at,
              i.employee_id, i.schedule_date,
              NULL, NULL, i.login_shift_datetime,
              i.login_updated_at, i.login_updated_by,
              NULL, NULL, i.logout_shift_datetime,
              i.logout_updated_at, i.logout_updated_by,
              i.campus_id, NULL, 'INSERT', @changed_at
          FROM inserted i
          WHERE NOT EXISTS (
              SELECT 1 FROM deleted d WHERE d.id = i.id
          );

          -- DELETE
          INSERT INTO dbo.employee_schedule_history
          (
              employee_schedule_id, created_by, created_at, deleted_at,
              employee_id, schedule_date,
              login_shift_id, old_login_shift_id, login_shift_datetime,
              login_updated_at, login_updated_by,
              logout_shift_id, old_logout_shift_id, logout_shift_datetime,
              logout_updated_at, logout_updated_by,
              campus_id, project_id, operation_type, changed_at
          )
          SELECT
              d.id, d.created_by, d.created_at, d.deleted_at,
              d.employee_id, d.schedule_date,
              NULL, NULL, d.login_shift_datetime,
              d.login_updated_at, d.login_updated_by,
              NULL, NULL, d.logout_shift_datetime,
              d.logout_updated_at, d.logout_updated_by,
              d.campus_id, NULL, 'DELETE', @changed_at
          FROM deleted d
          WHERE NOT EXISTS (
              SELECT 1 FROM inserted i WHERE i.id = d.id
          );
      END;
    `);
  }
}
