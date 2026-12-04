const http = require('http');

const PORT = process.env.PORT || 5000;

function makeRequest(options, postData) {
  return new Promise((resolve, reject) => {
    const req = http.request({ port: PORT, ...options }, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          resolve({ status: res.statusCode, data: parsed });
        } catch (e) {
          resolve({ status: res.statusCode, data });
        }
      });
    });

    req.on('error', (e) => reject(e));
    if (postData) {
      req.write(typeof postData === 'string' ? postData : JSON.stringify(postData));
    }
    req.end();
  });
}

async function runTests() {
  console.log('--- Testing College Complaint API Endpoints ---');
  let failures = 0;
  const check = (label, status, ok) => {
    console.log(`${label} -> Status: ${status} ${ok ? 'PASSED' : 'FAILED'}`);
    if (!ok) failures++;
  };

  // 1. Health check
  const health = await makeRequest({
    hostname: '127.0.0.1',
    path: '/api/health',
    method: 'GET'
  });
  check('1. GET /api/health', health.status, health.status === 200 && health.data.status === 'OK');

  // 2. Admin Login
  const adminLogin = await makeRequest(
    {
      hostname: '127.0.0.1',
      path: '/api/auth/login',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    },
    { email: 'admin@college.edu', password: 'admin123' }
  );
  check('2. POST /api/auth/login (Admin)', adminLogin.status, adminLogin.status === 200 && Boolean(adminLogin.data.token));
  const adminToken = adminLogin.data.token;

  // 3. Fetch Departments
  const depts = await makeRequest({
    hostname: '127.0.0.1',
    path: '/api/departments',
    method: 'GET'
  });
  check('3. GET /api/departments', depts.status, depts.status === 200 && Array.isArray(depts.data.departments) && depts.data.departments.length > 0);
  // 4. Registration rejects incomplete details without creating an account
  const invalidRegistration = await makeRequest(
    {
      hostname: '127.0.0.1',
      path: '/api/auth/register',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    },
    {}
  );
  check('4. POST /api/auth/register (reject incomplete data)', invalidRegistration.status, invalidRegistration.status === 400);

  // 5. Admin Statistics API
  const stats = await makeRequest({
    hostname: '127.0.0.1',
    path: '/api/admin/statistics',
    method: 'GET',
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  check('5. GET /api/admin/statistics', stats.status, stats.status === 200 && stats.data.total !== undefined);

  // 6. Student complaint data requires an authenticated registered user
  const studentComplaints = await makeRequest({
    hostname: '127.0.0.1',
    path: '/api/complaints/my',
    method: 'GET'
  });
  check('6. GET /api/complaints/my (unauthenticated)', studentComplaints.status, studentComplaints.status === 401);

  // 7. Admin API requires an authenticated administrator
  const rbac = await makeRequest({
    hostname: '127.0.0.1',
    path: '/api/admin/statistics',
    method: 'GET'
  });
  check('7. GET /api/admin/statistics (unauthenticated)', rbac.status, rbac.status === 401);

  console.log('--- All Backend API Verification Tests Finished ---');
  if (failures > 0) {
    process.exitCode = 1;
  }
}

runTests().catch((err) => {
  console.error('Test execution failed:', err);
  process.exitCode = 1;
});
