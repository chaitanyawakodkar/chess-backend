const { Pool } = require('pg');
require('dotenv').config();

const pool = new Pool({
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT,
});

const query = (text, params) => pool.query(text, params);

const initDb = async () => {
    try {
        await query(`
            CREATE TABLE IF NOT EXISTS users (
                id SERIAL PRIMARY KEY,
                username VARCHAR(50) UNIQUE NOT NULL,
                email VARCHAR(100) UNIQUE NOT NULL,
                password VARCHAR(255) NOT NULL,
                bullet_rating INTEGER DEFAULT 600,
                blitz_rating INTEGER DEFAULT 600,
                rapid_rating INTEGER DEFAULT 600
            )
        `);
        console.log('Database initialized successfully');
    } catch (err) {
        console.error('Error initializing database:', err);
    }
};

const updateRating = async (userId, newRating, format) => {
    try {
        const columnName = `${format}_rating`;
        const result = await query(
            `UPDATE users SET ${columnName} = $1 WHERE id = $2 RETURNING username, ${columnName}`,
            [newRating, userId]
        );
        if (result.rows.length > 0) {
            console.log(`Rating updated: ${result.rows[0].username} -> ${result.rows[0][columnName]} (${format})`);
        }
    } catch (err) {
        console.error(`Error updating ${format} rating:`, err);
    }
};

const getUserRating = async (userId, format) => {
    try {
        const columnName = `${format}_rating`;
        const result = await query(`SELECT ${columnName} FROM users WHERE id = $1`, [userId]);
        if (result.rows.length > 0) {
            return result.rows[0][columnName];
        }
        return null;
    } catch (err) {
        console.error(`Error fetching user ${format} rating:`, err);
        return null;
    }
};

module.exports = { query, initDb, updateRating, getUserRating };
