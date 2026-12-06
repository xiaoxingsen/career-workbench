'use client';

import { useEffect } from 'react';

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('Global error:', error);
  }, [error]);

  return (
    <html>
      <body style={{ margin: 0, fontFamily: 'system-ui, sans-serif' }}>
        <div style={{ display: 'flex', height: '100vh', alignItems: 'center', justifyContent: 'center', background: '#fafafa' }}>
          <div style={{ maxWidth: 400, padding: 32, textAlign: 'center', background: '#fff', borderRadius: 16, border: '1px solid #e4e4e7', boxShadow: '0 4px 24px rgba(0,0,0,0.08)' }}>
            <h2 style={{ fontSize: 18, fontWeight: 600, color: '#18181b', marginBottom: 8 }}>页面出错了</h2>
            <p style={{ fontSize: 14, color: '#71717a', marginBottom: 16 }}>遇到了意外错误，请刷新页面重试。</p>
            {error?.message && (
              <details style={{ marginBottom: 16, textAlign: 'left', fontSize: 12, color: '#52525b' }}>
                <summary style={{ cursor: 'pointer', color: '#71717a', textAlign: 'center' }}>
                  查看错误详情
                </summary>
                <pre style={{ marginTop: 8, padding: 8, background: '#f4f4f5', borderRadius: 6, whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 140, overflow: 'auto' }}>
                  {error.message}
                </pre>
              </details>
            )}
            <button
              onClick={() => window.location.reload()}
              style={{ padding: '8px 20px', fontSize: 14, fontWeight: 500, color: '#fff', background: '#18181b', border: 'none', borderRadius: 8, cursor: 'pointer' }}
            >
              刷新页面
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
