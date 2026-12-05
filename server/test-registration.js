const assert = require('assert');
const path = require('path');
const Module = require('module');

async function testRegistration(neonError, expectedStatus, shouldKeepLocalUser) {
  const authPath = path.join(__dirname, 'routes', 'auth.js');
  const routeRuns = [];
  const mockDb = {
    get: async (sql) => {
      if (sql.includes('LOWER(student_id)')) return undefined;
      if (sql.includes('LOWER(email)')) return undefined;
      if (sql.includes('SELECT u.id')) {
        return {
          id: 41,
          name: 'Test Student',
          student_id: 'TEST-41',
          email: 'test-41@example.edu',
          password_hash: 'hash',
          role: 'student',
          department_id: 1,
          department_name: 'Test Department',
          year: 1,
          phone: null
        };
      }
      throw new Error(`Unexpected get query: ${sql}`);
    },
    run: async (sql) => {
      routeRuns.push(sql);
      return { lastID: 41 };
    },
    all: async () => [],
    isPostgres: () => false
  };
  const originalLoad = Module._load;
  const originalConsoleError = console.error;

  Module._load = function (request, parent, isMain) {
    if (parent && parent.filename === authPath) {
      if (request === '../db') return mockDb;
      if (request === '../middleware/auth') {
        return {
          authenticateToken: (req, res, next) => next(),
          JWT_SECRET: 'test-secret'
        };
      }
      if (request === '../neon-helper') {
        return {
          saveRegistrationToNeon: async () => {
            if (neonError) throw neonError;
          },
          saveLoginToNeon: async () => {}
        };
      }
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  console.error = () => {};

  try {
    delete require.cache[authPath];
    const router = require(authPath);
    const handler = router.stack
      .find((layer) => layer.route && layer.route.path === '/register')
      .route.stack[0].handle;
    const response = {
      statusCode: 200,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      }
    };

    await handler({
      body: {
        name: 'Test Student',
        student_id: 'TEST-41',
        email: 'test-41@example.edu',
        password: 'password123',
        department_id: 1,
        year: 1
      },
      headers: { 'user-agent': 'registration-test' },
      socket: { remoteAddress: '127.0.0.1' }
    }, response);

    assert.strictEqual(response.statusCode, expectedStatus);
    const cleanupQueries = routeRuns.filter((sql) => sql.startsWith('DELETE FROM'));
    assert.strictEqual(cleanupQueries.length, shouldKeepLocalUser ? 0 : 3);
    if (shouldKeepLocalUser) {
      assert.strictEqual(routeRuns.filter((sql) => sql.startsWith('INSERT INTO')).length, 3);
      assert.strictEqual(response.body.message, 'Student registered successfully');
      assert.ok(response.body.token);
    }
  } finally {
    Module._load = originalLoad;
    console.error = originalConsoleError;
    delete require.cache[authPath];
  }
}

(async () => {
  await testRegistration(new Error('Neon unavailable'), 201, true);

  const duplicateError = new Error('Already registered in Neon');
  duplicateError.code = 'USER_ALREADY_EXISTS';
  await testRegistration(duplicateError, 409, false);

  console.log('Registration cloud-outage regression tests passed.');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
