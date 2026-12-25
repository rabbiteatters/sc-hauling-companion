import { Component, type ReactNode } from 'react'

type Props = {
  label?: string
  children: ReactNode
}

type State = {
  error: Error | null
}

/** Keeps the rest of the app up if a panel module or render throws. */
export class PanelErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    const label = this.props.label ?? 'This panel'
    return (
      <div className="panel-error" role="alert">
        <p className="field-error">
          {label} failed to load. {error.message}
        </p>
        <button
          type="button"
          className="ghost"
          onClick={() => this.setState({ error: null })}
        >
          Retry
        </button>
      </div>
    )
  }
}
