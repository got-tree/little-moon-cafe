# Little Moon Café ☾

A responsive, cozy anime-inspired virtual café starter app.

## Features
- Account registration and login (passwords hashed with bcrypt)
- Session-based authentication
- Four themed public chat rooms
- Private one-to-one messages
- Profile status and avatar customization
- Responsive desktop and mobile layouts
- SQLite persistence
- Socket.IO room updates and private-message notifications
- Basic rate limiting and server-side input validation

## Requirements
- Node.js 18 or newer
- npm

## Run locally
1. Extract the ZIP.
2. Open a terminal in the `virtual-cafe` folder.
3. Install dependencies:
   ```bash
   npm install
   ```
4. (Recommended) Copy `.env.example` to `.env` and set a long random `SESSION_SECRET`.
5. Start the server:
   ```bash
   npm start
   ```
6. Visit http://localhost:3000

The SQLite database (`cafe.db`) is created automatically in the project folder.

## Important before public deployment
This is a functional starter project, not a hardened production social network. Before exposing it publicly:
- Set `NODE_ENV=production` and a strong `SESSION_SECRET`.
- Use HTTPS and configure secure cookies.
- Replace Express's default in-memory session store with a persistent session store.
- Add moderation/report/block tools, account recovery, email verification, backups, and stronger abuse controls.
- Configure a reverse proxy and persistent disk for SQLite, or migrate to a managed database for multi-instance hosting.
- Review privacy, age-appropriate community rules, and applicable laws.
- Socket.IO real-time updates are best-effort; message history is persisted and loaded from the database.

## Project structure
```
virtual-cafe/
  server.js
  package.json
  .env.example
  public/
    index.html
    styles.css
    app.js
```

## Notes
- Usernames: 3–18 letters, numbers, or underscores.
- Passwords: 8–72 characters.
- Public messages and private messages are limited to 300 characters.
- No real-time voice or video chat is included.
