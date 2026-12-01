
import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateTeamSchedule1796107904207
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE [team_schedule] (
        [id] INT IDENTITY(1,1) NOT NULL,

        [campus_id] INT NOT NULL,
        [project_id] INT NOT NULL,
        [employee_id] INT NOT NULL,

        [schedule_date] DATE NOT NULL,

        [day_type] VARCHAR(20) NOT NULL,

        [login_shift_id] INT NULL,
        [logout_shift_id] INT NULL,

        [logout_date] DATE NULL,

        [created_by] VARCHAR(100) NOT NULL,
        [updated_by] VARCHAR(100) NULL,

        [created_at] DATETIME2 NOT NULL
          CONSTRAINT [DF_team_schedule_created_at]
          DEFAULT GETDATE(),

        [updated_at] DATETIME2 NOT NULL
          CONSTRAINT [DF_team_schedule_updated_at]
          DEFAULT GETDATE(),

        [deleted_at] DATETIME2 NULL,

        CONSTRAINT [PK_team_schedule]
          PRIMARY KEY ([id]),

        CONSTRAINT [FK_team_schedule_campus]
          FOREIGN KEY ([campus_id])
          REFERENCES [Campus]([id]),

        CONSTRAINT [FK_team_schedule_project]
          FOREIGN KEY ([project_id])
          REFERENCES [Project]([id]),

        CONSTRAINT [FK_team_schedule_employee]
          FOREIGN KEY ([employee_id])
          REFERENCES [Employee]([id]),

        CONSTRAINT [FK_team_schedule_login_shift]
          FOREIGN KEY ([login_shift_id])
          REFERENCES [Shift]([id]),

        CONSTRAINT [FK_team_schedule_logout_shift]
          FOREIGN KEY ([logout_shift_id])
          REFERENCES [Shift]([id]),

        CONSTRAINT [CK_team_schedule_day_type]
          CHECK ([day_type] IN ('WORKING', 'WEEK_OFF', 'HOLIDAY'))
      );
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX [UQ_team_schedule_employee_date]
      ON [team_schedule] ([employee_id], [schedule_date])
      WHERE [deleted_at] IS NULL;
    `);

    await queryRunner.query(`
      CREATE INDEX [IDX_team_schedule_project_date]
      ON [team_schedule] ([project_id], [schedule_date])
      WHERE [deleted_at] IS NULL;
    `);

    await queryRunner.query(`
      CREATE INDEX [IDX_team_schedule_campus_date]
      ON [team_schedule] ([campus_id], [schedule_date])
      WHERE [deleted_at] IS NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX [IDX_team_schedule_campus_date]
      ON [team_schedule];
    `);

    await queryRunner.query(`
      DROP INDEX [IDX_team_schedule_project_date]
      ON [team_schedule];
    `);

    await queryRunner.query(`
      DROP INDEX [UQ_team_schedule_employee_date]
      ON [team_schedule];
    `);

    await queryRunner.query(`
      DROP TABLE [team_schedule];
    `);
  }
}
