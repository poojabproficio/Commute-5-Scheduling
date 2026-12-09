
import { MigrationInterface, QueryRunner } from 'typeorm';

export class UpdateEmployeeScheduleAndPairShiftMapping1796719244520
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    // 1. Validate employee schedules before changing the schema.
    await queryRunner.query(`
      IF EXISTS (
        SELECT 1
        FROM dbo.employee_schedule es
        LEFT JOIN dbo.[Shift] loginShift
          ON loginShift.id = es.login_shift_id
        LEFT JOIN dbo.[Shift] logoutShift
          ON logoutShift.id = es.logout_shift_id
        WHERE
          es.login_shift_id IS NULL
          OR TRY_CONVERT(time(0), loginShift.login_time) IS NULL
          OR loginShift.campus_id <> es.campus_id
          OR loginShift.shift_direction <> 'login'
          OR (
            es.logout_shift_id IS NOT NULL
            AND (
              es.logout_date IS NULL
              OR TRY_CONVERT(time(0), logoutShift.logout_time) IS NULL
              OR logoutShift.campus_id <> es.campus_id
              OR logoutShift.shift_direction <> 'logout'
            )
          )
      )
      THROW 51000,
        'Migration stopped: employee_schedule contains invalid shift data.',
        1;
    `);

    // 2. Validate pair mappings.
    await queryRunner.query(`
      IF EXISTS (
        SELECT 1
        FROM dbo.pair_shift_mapping p
        LEFT JOIN dbo.[Shift] loginShift
          ON loginShift.id = p.shift_id
        LEFT JOIN dbo.[Shift] logoutShift
          ON logoutShift.id = p.paired_shift_id
        WHERE
          loginShift.id IS NULL
          OR logoutShift.id IS NULL
          OR TRY_CONVERT(time(0), loginShift.login_time) IS NULL
          OR TRY_CONVERT(time(0), logoutShift.logout_time) IS NULL
          OR loginShift.campus_id <> p.campus_id
          OR logoutShift.campus_id <> p.campus_id
          OR loginShift.shift_direction <> 'login'
          OR logoutShift.shift_direction <> 'logout'
      )
      THROW 51001,
        'Migration stopped: pair_shift_mapping contains invalid shift data.',
        1;
    `);

    // Prevent duplicate active campus/login-time mappings.
    await queryRunner.query(`
      IF EXISTS (
        SELECT
          p.campus_id,
          loginShift.login_time
        FROM dbo.pair_shift_mapping p
        INNER JOIN dbo.[Shift] loginShift
          ON loginShift.id = p.shift_id
        WHERE p.deleted_at IS NULL
        GROUP BY p.campus_id, loginShift.login_time
        HAVING COUNT(*) > 1
      )
      THROW 51002,
        'Migration stopped: duplicate campus login times exist.',
        1;
    `);

    // 3. Add datetime columns to employee_schedule.
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      ADD
        login_shift_datetime DATETIME2(0) NULL,
        logout_shift_datetime DATETIME2(0) NULL;
    `);

    // Convert the original date and shift time into full datetimes.
    // Logout is optional.
    await queryRunner.query(`
      UPDATE es
      SET
        login_shift_datetime =
          DATEADD(
            SECOND,
            DATEDIFF(
              SECOND,
              CAST('00:00:00' AS time(0)),
              TRY_CONVERT(time(0), loginShift.login_time)
            ),
            CAST(es.schedule_date AS datetime2(0))
          ),

        logout_shift_datetime =
          CASE
            WHEN es.logout_shift_id IS NOT NULL THEN
              DATEADD(
                SECOND,
                DATEDIFF(
                  SECOND,
                  CAST('00:00:00' AS time(0)),
                  TRY_CONVERT(time(0), logoutShift.logout_time)
                ),
                CAST(es.logout_date AS datetime2(0))
              )
            ELSE NULL
          END
      FROM dbo.employee_schedule es
      INNER JOIN dbo.[Shift] loginShift
        ON loginShift.id = es.login_shift_id
      LEFT JOIN dbo.[Shift] logoutShift
        ON logoutShift.id = es.logout_shift_id;
    `);

    // Login datetime and login shift are mandatory.
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      ALTER COLUMN login_shift_datetime DATETIME2(0) NOT NULL;

      ALTER TABLE dbo.employee_schedule
      ALTER COLUMN login_shift_id INT NOT NULL;
    `);

    // 4. Add time columns to pair_shift_mapping.
    await queryRunner.query(`
      ALTER TABLE dbo.pair_shift_mapping
      ADD
        login_shift_time TIME(0) NULL,
        corresponding_logout_shift_time TIME(0) NULL;
    `);

    // Populate new columns before removing the old shift IDs.
    await queryRunner.query(`
      UPDATE p
      SET
        login_shift_time =
          TRY_CONVERT(time(0), loginShift.login_time),

        corresponding_logout_shift_time =
          TRY_CONVERT(time(0), logoutShift.logout_time)
      FROM dbo.pair_shift_mapping p
      INNER JOIN dbo.[Shift] loginShift
        ON loginShift.id = p.shift_id
      INNER JOIN dbo.[Shift] logoutShift
        ON logoutShift.id = p.paired_shift_id;
    `);

    await queryRunner.query(`
      ALTER TABLE dbo.pair_shift_mapping
      ALTER COLUMN login_shift_time TIME(0) NOT NULL;

      ALTER TABLE dbo.pair_shift_mapping
      ALTER COLUMN corresponding_logout_shift_time TIME(0) NOT NULL;
    `);

    // 5. Remove employee_schedule indexes.
    await queryRunner.query(`
      DROP INDEX IX_employee_schedule_campus_date
      ON dbo.employee_schedule;

      DROP INDEX IX_employee_schedule_project_date
      ON dbo.employee_schedule;

      DROP INDEX UQ_employee_schedule_employee_schedule_date
      ON dbo.employee_schedule;
    `);

    // 6. Remove constraints that depend on columns being removed.
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      DROP CONSTRAINT CK_employee_schedule_at_least_one_shift;

      ALTER TABLE dbo.employee_schedule
      DROP CONSTRAINT CK_employee_schedule_logout_date;

      ALTER TABLE dbo.employee_schedule
      DROP CONSTRAINT CK_employee_schedule_login_source;

      ALTER TABLE dbo.employee_schedule
      DROP CONSTRAINT CK_employee_schedule_logout_source;

      ALTER TABLE dbo.employee_schedule
      DROP CONSTRAINT CK_employee_schedule_login_status;

      ALTER TABLE dbo.employee_schedule
      DROP CONSTRAINT CK_employee_schedule_logout_status;

      ALTER TABLE dbo.employee_schedule
      DROP CONSTRAINT DF_employee_schedule_updated_at;
    `);

    // 7. Remove unwanted employee_schedule columns.
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      DROP COLUMN
        updated_by,
        updated_at,
        schedule_date,
        logout_date,
        login_status,
        logout_status,
        login_source,
        logout_source,
        login_override_reason,
        logout_override_reason;
    `);

    // 8. Recreate schedule_date as an internal computed column.
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      ADD schedule_date AS
        CONVERT(date, login_shift_datetime) PERSISTED;
    `);

    // Restore date-based indexes and employee/day uniqueness.
    await queryRunner.query(`
      CREATE INDEX IX_employee_schedule_campus_date
      ON dbo.employee_schedule (campus_id, schedule_date);

      CREATE INDEX IX_employee_schedule_project_date
      ON dbo.employee_schedule (project_id, schedule_date);

      CREATE UNIQUE INDEX UQ_employee_schedule_employee_schedule_date
      ON dbo.employee_schedule (employee_id, schedule_date)
      WHERE deleted_at IS NULL;
    `);

    // 9. Remove old pair_shift_mapping index and Shift foreign keys.
    await queryRunner.query(`
      DROP INDEX UQ_pair_shift_mapping_campus_login_shift
      ON dbo.pair_shift_mapping;

      ALTER TABLE dbo.pair_shift_mapping
      DROP CONSTRAINT FK_pair_shift_mapping_LoginShift;

      ALTER TABLE dbo.pair_shift_mapping
      DROP CONSTRAINT FK_pair_shift_mapping_LogoutShift;
    `);

    // 10. Remove old shift ID columns.
    await queryRunner.query(`
      ALTER TABLE dbo.pair_shift_mapping
      DROP COLUMN shift_id, paired_shift_id;
    `);

    // Retain campus FK and audit columns.
    await queryRunner.query(`
      CREATE UNIQUE INDEX UQ_pair_shift_mapping_campus_login_shift
      ON dbo.pair_shift_mapping (campus_id, login_shift_time)
      WHERE deleted_at IS NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // 1. Verify original shift IDs can be reconstructed.
    await queryRunner.query(`
      IF EXISTS (
        SELECT 1
        FROM dbo.pair_shift_mapping p
        OUTER APPLY (
          SELECT COUNT(*) AS match_count
          FROM dbo.[Shift] s
          WHERE s.campus_id = p.campus_id
            AND TRY_CONVERT(time(0), s.login_time) =
                p.login_shift_time
            AND s.shift_direction = 'login'
        ) matches
        WHERE matches.match_count <> 1
      )
      THROW 51010,
        'Rollback stopped: original login shift IDs cannot be uniquely reconstructed.',
        1;

      IF EXISTS (
        SELECT 1
        FROM dbo.pair_shift_mapping p
        OUTER APPLY (
          SELECT COUNT(*) AS match_count
          FROM dbo.[Shift] s
          WHERE s.campus_id = p.campus_id
            AND TRY_CONVERT(time(0), s.logout_time) =
                p.corresponding_logout_shift_time
            AND s.shift_direction = 'logout'
        ) matches
        WHERE matches.match_count <> 1
      )
      THROW 51011,
        'Rollback stopped: original logout shift IDs cannot be uniquely reconstructed.',
        1;
    `);

    // 2. Remove new pair mapping index.
    await queryRunner.query(`
      DROP INDEX UQ_pair_shift_mapping_campus_login_shift
      ON dbo.pair_shift_mapping;
    `);

    // 3. Restore original pair mapping ID columns.
    await queryRunner.query(`
      ALTER TABLE dbo.pair_shift_mapping
      ADD
        shift_id INT NULL,
        paired_shift_id INT NULL;
    `);

    await queryRunner.query(`
      UPDATE p
      SET
        shift_id = loginShift.id,
        paired_shift_id = logoutShift.id
      FROM dbo.pair_shift_mapping p
      INNER JOIN dbo.[Shift] loginShift
        ON loginShift.campus_id = p.campus_id
       AND TRY_CONVERT(time(0), loginShift.login_time) =
           p.login_shift_time
       AND loginShift.shift_direction = 'login'
      INNER JOIN dbo.[Shift] logoutShift
        ON logoutShift.campus_id = p.campus_id
       AND TRY_CONVERT(time(0), logoutShift.logout_time) =
           p.corresponding_logout_shift_time
       AND logoutShift.shift_direction = 'logout';
    `);

    await queryRunner.query(`
      ALTER TABLE dbo.pair_shift_mapping
      ALTER COLUMN shift_id INT NOT NULL;

      ALTER TABLE dbo.pair_shift_mapping
      ALTER COLUMN paired_shift_id INT NOT NULL;

      ALTER TABLE dbo.pair_shift_mapping
      ADD CONSTRAINT FK_pair_shift_mapping_LoginShift
        FOREIGN KEY (shift_id) REFERENCES dbo.[Shift](id);

      ALTER TABLE dbo.pair_shift_mapping
      ADD CONSTRAINT FK_pair_shift_mapping_LogoutShift
        FOREIGN KEY (paired_shift_id) REFERENCES dbo.[Shift](id);

      CREATE UNIQUE INDEX UQ_pair_shift_mapping_campus_login_shift
      ON dbo.pair_shift_mapping (campus_id, shift_id)
      WHERE deleted_at IS NULL;
    `);

    await queryRunner.query(`
      ALTER TABLE dbo.pair_shift_mapping
      DROP COLUMN
        login_shift_time,
        corresponding_logout_shift_time;
    `);

    // 4. Remove computed schedule_date and its indexes.
    await queryRunner.query(`
      DROP INDEX UQ_employee_schedule_employee_schedule_date
      ON dbo.employee_schedule;

      DROP INDEX IX_employee_schedule_campus_date
      ON dbo.employee_schedule;

      DROP INDEX IX_employee_schedule_project_date
      ON dbo.employee_schedule;

      ALTER TABLE dbo.employee_schedule
      DROP COLUMN schedule_date;
    `);

    // 5. Restore physical date columns.
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      ADD
        schedule_date DATE NULL,
        logout_date DATE NULL;
    `);

    await queryRunner.query(`
      UPDATE dbo.employee_schedule
      SET
        schedule_date = CONVERT(date, login_shift_datetime),
        logout_date = CONVERT(date, logout_shift_datetime);
    `);

    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      ALTER COLUMN schedule_date DATE NOT NULL;
    `);

    // 6. Restore removed audit, status, source and reason columns.
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      ADD
        updated_by VARCHAR(100) NULL,
        updated_at DATETIME2(7) NOT NULL
          CONSTRAINT DF_employee_schedule_updated_at
          DEFAULT GETDATE(),

        login_status VARCHAR(20) NULL,
        logout_status VARCHAR(20) NULL,
        login_source VARCHAR(20) NULL,
        logout_source VARCHAR(20) NULL,

        login_override_reason VARCHAR(500) NULL,
        logout_override_reason VARCHAR(500) NULL;
    `);

    // Restore original nullable login shift ID.
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      ALTER COLUMN login_shift_id INT NULL;
    `);

    // 7. Restore original employee_schedule constraints.
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      ADD CONSTRAINT CK_employee_schedule_at_least_one_shift
        CHECK (
          login_shift_id IS NOT NULL
          OR logout_shift_id IS NOT NULL
        );

      ALTER TABLE dbo.employee_schedule
      ADD CONSTRAINT CK_employee_schedule_logout_date
        CHECK (
          logout_date IS NULL
          OR DATEDIFF(day, schedule_date, logout_date) IN (0, 1)
        );

      ALTER TABLE dbo.employee_schedule
      ADD CONSTRAINT CK_employee_schedule_login_status
        CHECK (
          login_status IS NULL
          OR login_status IN ('SCHEDULED', 'CANCELLED')
        );

      ALTER TABLE dbo.employee_schedule
      ADD CONSTRAINT CK_employee_schedule_logout_status
        CHECK (
          logout_status IS NULL
          OR logout_status IN ('SCHEDULED', 'CANCELLED')
        );

      ALTER TABLE dbo.employee_schedule
      ADD CONSTRAINT CK_employee_schedule_login_source
        CHECK (
          login_source IS NULL
          OR login_source IN (
            'EMPLOYEE', 'MANAGER', 'ADMIN', 'UPLOAD', 'APPROVAL'
          )
        );

      ALTER TABLE dbo.employee_schedule
      ADD CONSTRAINT CK_employee_schedule_logout_source
        CHECK (
          logout_source IS NULL
          OR logout_source IN (
            'EMPLOYEE', 'MANAGER', 'ADMIN', 'UPLOAD', 'APPROVAL'
          )
        );
    `);

    // 8. Restore original indexes.
    await queryRunner.query(`
      CREATE INDEX IX_employee_schedule_campus_date
      ON dbo.employee_schedule (campus_id, schedule_date);

      CREATE INDEX IX_employee_schedule_project_date
      ON dbo.employee_schedule (project_id, schedule_date);

      CREATE UNIQUE INDEX UQ_employee_schedule_employee_schedule_date
      ON dbo.employee_schedule (employee_id, schedule_date)
      WHERE deleted_at IS NULL;
    `);

    // 9. Remove the new datetime columns.
    await queryRunner.query(`
      ALTER TABLE dbo.employee_schedule
      DROP COLUMN
        login_shift_datetime,
        logout_shift_datetime;
    `);
  }
}
