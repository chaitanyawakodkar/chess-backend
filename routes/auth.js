const express = require('express');
const bcrypt = require('bcrypt');
const { query } = require('../db');
const { OAuth2Client } = require('google-auth-library');

const client = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

const router = express.Router();

router.post('/signup', async (req, res) => {
    const { username, email, password, rating } = req.body;

    if (!username || !email || !password) {
        return res.status(400).json({ error: 'Username, email, and password are required' });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
        return res.status(400).json({ error: 'Invalid email format' });
    }

    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        const initialRating = rating || 600;
        const result = await query(
            'INSERT INTO users (username, email, password, bullet_rating, blitz_rating, rapid_rating) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, username, email, bullet_rating, blitz_rating, rapid_rating',
            [username, email, hashedPassword, initialRating, initialRating, initialRating]
        );
        res.status(201).json({ 
            message: 'User created successfully', 
            user: {
                id: result.rows[0].id,
                username: result.rows[0].username,
                email: result.rows[0].email,
                bulletRating: result.rows[0].bullet_rating,
                blitzRating: result.rows[0].blitz_rating,
                rapidRating: result.rows[0].rapid_rating
            } 
        });
    } catch (error) {
        console.error('Signup error:', error);
        if (error.code === '23505') {
            res.status(400).json({ error: 'Username or email already exists' });
        } else {
            res.status(500).json({ error: 'Internal server error' });
        }
    }
});

router.post('/login', async (req, res) => {
    const { email, password } = req.body;

    if (!email || !password) {
        return res.status(400).json({ error: 'Email and password are required' });
    }

    try {
        const result = await query('SELECT * FROM users WHERE email = $1', [email]);
        const user = result.rows[0];

        if (!user) {
            return res.status(400).json({ error: 'Invalid credentials' });
        }

        if (!user.password) {
            return res.status(400).json({ error: 'This account uses Google Login. Please sign in with Google.' });
        }

        const isMatch = await bcrypt.compare(password, user.password);
        if (!isMatch) {
            return res.status(400).json({ error: 'Invalid credentials' });
        }

        res.json({
            message: 'Login successful',
            user: { 
                id: user.id, 
                username: user.username, 
                email: user.email, 
                bulletRating: user.bullet_rating,
                blitzRating: user.blitz_rating,
                rapidRating: user.rapid_rating
            }
        });
    } catch (error) {
        console.error('Login error:', error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

router.post('/google-login', async (req, res) => {
    const { credential, rating } = req.body;

    if (!credential) {
        return res.status(400).json({ error: 'Google credential is required' });
    }

    try {
        const ticket = await client.verifyIdToken({
            idToken: credential,
            audience: process.env.GOOGLE_CLIENT_ID,
        });
        const payload = ticket.getPayload();
        const { sub: googleId, email, name, email_verified } = payload;

        if (!email_verified) {
            return res.status(400).json({ error: 'Google email is not verified' });
        }

        // 1. Check if user exists with this google_id
        let result = await query('SELECT * FROM users WHERE google_id = $1', [googleId]);
        let user = result.rows[0];

        if (!user) {
            // 2. Check if user exists with this email but no google_id
            result = await query('SELECT * FROM users WHERE email = $1', [email]);
            user = result.rows[0];

            if (user) {
                // Link Google account to existing email account
                await query('UPDATE users SET google_id = $1 WHERE id = $2', [googleId, user.id]);
                user.google_id = googleId;
            } else {
                // 3. Create new user
                // Default to 600 if no rating provided (e.g. from login page)
                const initialRating = rating || 600;
                const username = name || email.split('@')[0];
                
                result = await query(
                    'INSERT INTO users (username, email, google_id, bullet_rating, blitz_rating, rapid_rating) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, username, email, bullet_rating, blitz_rating, rapid_rating',
                    [username, email, googleId, initialRating, initialRating, initialRating]
                );
                user = result.rows[0];
            }
        }

        res.json({
            message: 'Google login successful',
            user: { 
                id: user.id || user.id, 
                username: user.username, 
                email: user.email, 
                bulletRating: user.bullet_rating || user.bulletRating,
                blitzRating: user.blitz_rating || user.blitzRating,
                rapidRating: user.rapid_rating || user.rapidRating
            }
        });
    } catch (error) {
        console.error('Google login error:', error);
        res.status(500).json({ error: 'Internal server error during Google authentication' });
    }
});

module.exports = router;
