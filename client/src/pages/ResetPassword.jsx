import React, { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  KeyRound,
  Lock,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
  ArrowLeft,
  ShieldCheck
} from 'lucide-react';
import { api } from '../services/api';

export default function ResetPassword() {
  const { token } = useParams();
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [valid, setValid] = useState(null);

  useEffect(() => {
    let active = true;
    api.validateResetToken(token)
      .then(() => {
        if (active) setValid(true);
      })
      .catch((err) => {
        if (active) {
          setValid(false);
          setError(err.message || 'This password reset link is invalid or has expired.');
        }
      });
    return () => {
      active = false;
    };
  }, [token]);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setMessage('');
    setError('');

    if (password.trim().length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }

    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    try {
      const data = await api.resetPassword(token, password);
      setMessage(data.message);
    } catch (err) {
      setError(err.message || 'Unable to reset password.');
    } finally {
      setLoading(false);
    }
  };

  const passwordsMatch = confirmPassword.length > 0 && password === confirmPassword;
  const passwordStrong = password.trim().length >= 8;

  return (
    <div className="auth-recovery-wrap">
      <div className="card auth-recovery-card">
        {/* Top Branded Gradient Header */}
        <div className={`auth-recovery-banner ${message ? 'emerald' : ''}`}>
          <div className="auth-recovery-icon">
            {message ? <CheckCircle2 size={28} /> : <KeyRound size={28} />}
          </div>
          <h2 style={{ fontSize: '1.65rem', fontWeight: 800, color: '#ffffff', marginBottom: '0.35rem' }}>
            {message ? 'Password Updated!' : 'Create New Password'}
          </h2>
          <p style={{ color: '#dbeafe', fontSize: '0.9rem', margin: 0 }}>
            {message
              ? 'Your account credentials have been securely updated.'
              : 'Choose a strong password for your College Complaint Box account.'}
          </p>
        </div>

        <div className="auth-recovery-body">
          {valid === null && (
            <div style={{ textAlign: 'center', padding: '1.5rem 0', color: 'var(--text-muted)', fontWeight: 600 }}>
              Verifying your secure reset link...
            </div>
          )}

          {valid === false && (
            <>
              <div className="auth-alert auth-alert-danger">
                <AlertCircle size={18} style={{ flexShrink: 0, marginTop: '1px' }} />
                <span>{error}</span>
              </div>

              <Link
                to="/forgot-password"
                className="btn btn-primary"
                style={{ width: '100%', padding: '0.85rem' }}
              >
                Request a New Reset Link
              </Link>

              <div style={{ textAlign: 'center', marginTop: '1.25rem', fontSize: '0.9rem' }}>
                <Link to="/login" style={{ fontWeight: 700, color: 'var(--primary-500)' }}>
                  <ArrowLeft size={15} style={{ verticalAlign: 'middle', marginRight: '4px' }} />
                  Back to System Login
                </Link>
              </div>
            </>
          )}

          {valid === true && (
            <>
              {message && (
                <div className="auth-alert auth-alert-success">
                  <CheckCircle2 size={18} style={{ flexShrink: 0, marginTop: '1px' }} />
                  <span>{message}</span>
                </div>
              )}

              {error && (
                <div className="auth-alert auth-alert-danger">
                  <AlertCircle size={18} style={{ flexShrink: 0, marginTop: '1px' }} />
                  <span>{error}</span>
                </div>
              )}

              {!message ? (
                <form onSubmit={handleSubmit}>
                  <div className="form-group">
                    <label className="form-label">New Password</label>
                    <div className="auth-input-wrap">
                      <Lock size={17} className="auth-input-icon" />
                      <input
                        type={showPassword ? 'text' : 'password'}
                        className="form-control"
                        style={{ paddingLeft: '2.45rem', paddingRight: '2.5rem' }}
                        value={password}
                        onChange={(event) => {
                          setPassword(event.target.value);
                          if (error) setError('');
                        }}
                        placeholder="Minimum 6 characters"
                        required
                      />
                      <button
                        type="button"
                        className="auth-input-toggle"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                      >
                        {showPassword ? <EyeOff size={17} /> : <Eye size={17} />}
                      </button>
                    </div>
                    {password.length > 0 && (
                      <div style={{
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        marginTop: '0.35rem',
                        color: password.trim().length < 6 ? '#ef4444' : (passwordStrong ? '#10b981' : '#f59e0b')
                      }}>
                        {password.trim().length < 6
                          ? 'Too short (minimum 6 characters)'
                          : (passwordStrong ? 'Strong password length' : 'Valid password (8+ characters recommended)')}
                      </div>
                    )}
                  </div>

                  <div className="form-group">
                    <label className="form-label">Confirm New Password</label>
                    <div className="auth-input-wrap">
                      <Lock size={17} className="auth-input-icon" />
                      <input
                        type={showConfirm ? 'text' : 'password'}
                        className="form-control"
                        style={{ paddingLeft: '2.45rem', paddingRight: '2.5rem' }}
                        value={confirmPassword}
                        onChange={(event) => {
                          setConfirmPassword(event.target.value);
                          if (error) setError('');
                        }}
                        placeholder="Re-enter new password"
                        required
                      />
                      <button
                        type="button"
                        className="auth-input-toggle"
                        onClick={() => setShowConfirm((prev) => !prev)}
                        aria-label={showConfirm ? 'Hide confirmation' : 'Show confirmation'}
                      >
                        {showConfirm ? <EyeOff size={17} /> : <Eye size={17} />}
                      </button>
                    </div>
                    {confirmPassword.length > 0 && (
                      <div style={{
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        marginTop: '0.35rem',
                        color: passwordsMatch ? '#10b981' : '#ef4444'
                      }}>
                        {passwordsMatch ? 'Passwords match' : 'Passwords do not match'}
                      </div>
                    )}
                  </div>

                  <button
                    type="submit"
                    className="btn btn-primary"
                    style={{ width: '100%', padding: '0.85rem', fontSize: '0.95rem', marginTop: '0.35rem' }}
                    disabled={loading}
                  >
                    {loading ? 'Updating Password...' : 'Save New Password'} <KeyRound size={17} />
                  </button>
                </form>
              ) : (
                <Link
                  to="/login"
                  className="btn btn-success"
                  style={{ width: '100%', padding: '0.85rem', fontSize: '0.95rem' }}
                >
                  Continue to System Login
                </Link>
              )}

              <div className="auth-security-note">
                <ShieldCheck size={16} color="#10b981" style={{ flexShrink: 0 }} />
                <span>Your new password is encrypted with bcrypt before saving.</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
