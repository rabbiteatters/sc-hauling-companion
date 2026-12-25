import { Component } from 'react'
import type { ReactNode } from 'react'

type Props = { children?: ReactNode }
type State = { error: Error | null }

/** Top-level catch so a boot crash shows Reload instead of a blank page. */
export class RootErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  render() {
    if (this.state.error) {
      return (
        <div className="boot">
          <h1>SC Hauling Companion</h1>
          <p className="field-error">{this.state.error.message}</p>
          <button
            type="button"
            className="primary"
            onClick={() => location.reload()}
          >
            Reload
          </button>
        </div>
      )
    }
    return this.props.children
  }
}
