import React from 'react';

export default class ErrorBoundary extends React.Component {
    constructor(props) {
        super(props);
        this.state = { hasError: false, error: null };
    }

    static getDerivedStateFromError(error) {
        return { hasError: true, error };
    }

    componentDidCatch(error, info) {
        console.error('[ErrorBoundary]', error, info?.componentStack);
    }

    handleRetry = () => {
        this.setState({ hasError: false, error: null });
    };

    render() {
        if (this.state.hasError) {
            return (
                <div style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    height: '100%',
                    minHeight: '120px',
                    gap: '12px',
                    color: '#888',
                    fontFamily: 'Outfit, sans-serif',
                }}>
                    <span style={{ fontSize: '1.1rem', color: '#ccc' }}>
                        Something went wrong
                    </span>
                    <span style={{ fontSize: '0.75rem', color: '#666', maxWidth: '300px', textAlign: 'center' }}>
                        {this.state.error?.message || 'An unexpected error occurred'}
                    </span>
                    <button
                        onClick={this.handleRetry}
                        style={{
                            background: 'rgba(255,255,255,0.08)',
                            border: '1px solid rgba(255,255,255,0.15)',
                            color: '#fff',
                            padding: '6px 16px',
                            borderRadius: '6px',
                            cursor: 'pointer',
                            fontSize: '0.8rem',
                            fontFamily: 'Outfit, sans-serif',
                        }}
                    >
                        Retry
                    </button>
                </div>
            );
        }
        return this.props.children;
    }
}
