import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Mail, ArrowLeft, CheckCircle2, AlertCircle, ShieldCheck, Send, ExternalLink } from 'lucide-react';
import { api } from '../services/api';

export default function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [message, setMessage] = useState('');
  const [devResetUrl, setDevResetUrl] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    setMessage('');
    setDevResetUrl('');
    setError('');
    setLoading(true);

    try {
      const data = await api.forgotPassword(email);
      setMessage(data.message);
      if (data.devResetUrl) {
        setDevResetUrl(data.devResetUrl);
      }
    } catch (err) {
      setError(err.message || 'Unable to send password reset link.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="auth-recovery-wrap">
      <div className="card auth-recovery-card">
        {/* Top Branded Gradient Header */}
        <div className="auth-recovery-banner">
          <div className="auth-recovery-icon">
            <Mail size={28} />
          </div>
          <h2 style={{ fontSize: '1.65rem', fontWeight: 800, color: '#ffffff', marginBottom: '0.35rem' }}>
            Forgot Password?
          </h2>
          <p style={{ color: '#dbeafe', fontSize: '0.9rem', margin: 0 }}>
            Enter your registered college email and we will send you a secure reset link.
          </p>
        </div>

        <div className="auth-recovery-body">
          {message && (
            <div className="auth-alert auth-alert-success">
              <CheckCircle2 size={18} style={{ flexShrink: 0, marginTop: '1px' }} />
              <div>
                <div>{message}</div>
                {devResetUrl && (
                  <div style={{ marginTop: '0.65rem' }}>
                    <Link
                      to={devResetUrl.replace(/^https?:\/\/[^/]+/, '')}
                      className="btn btn-success btn-sm"
                      style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                    >
                      Open Reset Password Page <ExternalLink size={14} />
                    </Link>
                  </div>
                )}
              </div>
            </div>
          )}

          {error && (
            <div className="auth-alert auth-alert-danger">
              <AlertCircle size={18} style={{ flexShrink: 0, marginTop: '1px' }} />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit}>
            <div className="form-group">
              <label className="form-label">College Email Address</label>
              <div className="auth-input-wrap">
                <Mail size={17} className="auth-input-icon" />
                <input
                  type="email"
                  className="form-control"
                  style={{ paddingLeft: '2.45rem' }}
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    if (error) setError('');
                  }}
                  placeholder="you@college.edu"
                  required
                />
              </div>
            </div>

            <button
              type="submit"
              className="btn btn-primary"
              style={{ width: '100%', padding: '0.85rem', fontSize: '0.95rem' }}
              disabled={loading}
            >
              {loading ? 'Sending Reset Link...' : 'Send Password Reset Link'} <Send size={17} />
            </button>
          </form>

          <div className="auth-security-note">
            <ShieldCheck size={16} color="var(--primary-500)" style={{ flexShrink: 0 }} />
            <span>Reset links expire automatically after 1 hour and can only be used once.</span>
          </div>

          <div style={{ textAlign: 'center', marginTop: '1.35rem', fontSize: '0.9rem' }}>
            <Link
              to="/login"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                fontWeight: 700,
                color: 'var(--primary-500)'
              }}
            >
              <ArrowLeft size={16} /> Back to System Login
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
