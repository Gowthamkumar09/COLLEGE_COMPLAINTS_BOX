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
  const firstDeptId = depts.data?.departments?.[0]?.id || 1;

  // 4. Student Login (auto-register test student if not present yet)
  let studentLogin = await makeRequest(
    {
      hostname: '127.0.0.1',
      path: '/api/auth/login',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' }
    },
    { email: 'rahul@college.edu', password: 'student123' }
  );

  if (studentLogin.status === 401) {
    studentLogin = await makeRequest(
      {
        hostname: '127.0.0.1',
        path: '/api/auth/register',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      },
      {
        name: 'Rahul Kumar',
        student_id: 'STU2026001',
        email: 'rahul@college.edu',
        password: 'student123',
        department_id: firstDeptId,
        year: 3,
        phone: '9876543210'
      }
    );
    check(
      '4. POST /api/auth/register (Seed Test Student)',
      studentLogin.status,
      studentLogin.status === 201 && Boolean(studentLogin.data.token) && !studentLogin.data.user?.password_hash
    );
  } else {
    check('4. POST /api/auth/login (Student)', studentLogin.status, studentLogin.status === 200 && Boolean(studentLogin.data.token));
  }
  const studentToken = studentLogin.data.token;

  // 5. Admin Statistics API
  const stats = await makeRequest({
    hostname: '127.0.0.1',
    path: '/api/admin/statistics',
    method: 'GET',
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  check('5. GET /api/admin/statistics', stats.status, stats.status === 200 && stats.data.total !== undefined);

  // 6. Student Complaints
  const studentComplaints = await makeRequest({
    hostname: '127.0.0.1',
    path: '/api/complaints/my',
    method: 'GET',
    headers: { Authorization: `Bearer ${studentToken}` }
  });
  check('6. GET /api/complaints/my', studentComplaints.status, studentComplaints.status === 200 && Array.isArray(studentComplaints.data.complaints));

  // 7. RBAC check (student blocked from admin endpoint)
  const rbac = await makeRequest({
    hostname: '127.0.0.1',
    path: '/api/admin/statistics',
    method: 'GET',
    headers: { Authorization: `Bearer ${studentToken}` }
  });
  check('7. RBAC Student -> /api/admin/statistics', rbac.status, rbac.status === 403);

  console.log('--- All Backend API Verification Tests Finished ---');
  if (failures > 0) {
    process.exitCode = 1;
  }
}

runTests().catch((err) => {
  console.error('Test execution failed:', err);
  process.exitCode = 1;
});
