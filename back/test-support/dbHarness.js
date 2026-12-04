import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import mysql from 'mysql2/promise';

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
process.env.DOTENV_CONFIG_QUIET = 'true';
dotenv.config({ path: path.resolve(currentDirectory, '../.env'), quiet: true });

const quoteIdentifier = (value) => `\`${String(value).replace(/`/g, '``')}\``;

const getConnectionOptions = (database) => ({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database
});

export const setupTestDatabase = async () => {
    const sourceDatabase = process.env.DB_NAME;
    if (!sourceDatabase) {
        throw new Error('DB_NAME no está definido en back/.env.');
    }

    const testDatabase = `pos_s_test_${process.pid}_${Date.now()}`;
    let adminConnection;
    let sourceConnection;

    try {
        adminConnection = await mysql.createConnection(getConnectionOptions());
        sourceConnection = await mysql.createConnection(getConnectionOptions(sourceDatabase));

        await adminConnection.query(
            `CREATE DATABASE ${quoteIdentifier(testDatabase)} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
        );
        await adminConnection.query(`USE ${quoteIdentifier(testDatabase)}`);
        await adminConnection.query('SET FOREIGN_KEY_CHECKS = 0');

        const [tables] = await sourceConnection.query(
            "SHOW FULL TABLES WHERE Table_type = 'BASE TABLE'"
        );

        for (const row of tables) {
            const tableName = Object.values(row)[0];
            const [createRows] = await sourceConnection.query(
                `SHOW CREATE TABLE ${quoteIdentifier(tableName)}`
            );
            await adminConnection.query(createRows[0]['Create Table']);
        }

        await adminConnection.query('SET FOREIGN_KEY_CHECKS = 1');
        process.env.DB_NAME = testDatabase;

        return {
            name: testDatabase,
            sourceName: sourceDatabase,
            async teardown() {
                if (!adminConnection) return;
                try {
                    await adminConnection.query('SET FOREIGN_KEY_CHECKS = 0');
                    await adminConnection.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(testDatabase)}`);
                } finally {
                    await adminConnection.end();
                    adminConnection = null;
                }
            }
        };
    } catch (error) {
        if (adminConnection) {
            try {
                await adminConnection.query(`DROP DATABASE IF EXISTS ${quoteIdentifier(testDatabase)}`);
            } catch {}
            await adminConnection.end().catch(() => {});
        }
        throw error;
    } finally {
        if (sourceConnection) {
            await sourceConnection.end().catch(() => {});
        }
    }
};
