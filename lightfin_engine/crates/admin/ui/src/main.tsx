import { createRoot } from 'react-dom/client'
import { Router } from 'wouter'

import { AccountGate } from './modules/account/AccountGate'

import './style.css'

createRoot(document.getElementById('root')!).render(
  <Router>
    <AccountGate />
  </Router>,
)
