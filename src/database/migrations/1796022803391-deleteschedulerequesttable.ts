
import { MigrationInterface, QueryRunner } from "typeorm";

export class Deleteschedulerequesttable1796022803391
  implements MigrationInterface {

  public async up(queryRunner: QueryRunner): Promise<void> {
    // Drop child table first
    await queryRunner.query(`
      IF OBJECT_ID('schedule_request_item', 'U') IS NOT NULL
      BEGIN
        DROP TABLE schedule_request_item;
      END
    `);

    // Drop parent table
    await queryRunner.query(`
      IF OBJECT_ID('schedule_request', 'U') IS NOT NULL
      BEGIN
        DROP TABLE schedule_request;
      END
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Table recreation is intentionally not implemented yet.
  }
}
