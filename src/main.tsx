import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';

// No StrictMode: double-mounting races webcam streams / WebGL contexts.
createRoot(document.getElementById('root')!).render(<App />);
