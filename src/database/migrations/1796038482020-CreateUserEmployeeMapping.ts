
import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateUserEmployeeMapping1796038482020
  implements MigrationInterface
{
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE [user_employee_mapping] (
        [id] INT IDENTITY(1,1) NOT NULL,
        [user_id] INT NOT NULL,
        [campus_id] INT NOT NULL,
        [employee_id] INT NOT NULL,

        [created_by] NVARCHAR(100) NOT NULL,
        [updated_by] NVARCHAR(100) NULL,

        [created_at] DATETIME2 NOT NULL
          CONSTRAINT [DF_user_employee_mapping_created_at]
          DEFAULT SYSDATETIME(),

        [updated_at] DATETIME2 NOT NULL
          CONSTRAINT [DF_user_employee_mapping_updated_at]
          DEFAULT SYSDATETIME(),

        [deleted_at] DATETIME2 NULL,

        CONSTRAINT [PK_user_employee_mapping]
          PRIMARY KEY ([id]),

        CONSTRAINT [FK_user_employee_mapping_user]
          FOREIGN KEY ([user_id])
          REFERENCES [User]([id]),

        CONSTRAINT [FK_user_employee_mapping_campus]
          FOREIGN KEY ([campus_id])
          REFERENCES [Campus]([id]),

        CONSTRAINT [FK_user_employee_mapping_employee]
          FOREIGN KEY ([employee_id])
          REFERENCES [Employee]([id])
      );
    `);

    await queryRunner.query(`
      CREATE UNIQUE INDEX [UQ_user_employee_mapping_user_campus]
      ON [user_employee_mapping] ([user_id], [campus_id])
      WHERE [deleted_at] IS NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE [user_employee_mapping];
    `);
  }
}
