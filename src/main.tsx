import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import '@fontsource-variable/jetbrains-mono';
import './styles.css';
import './fullscreen.css';
import './theme.css';

document.documentElement.dataset.theme = window.claimspanApi.initialTheme;
document.documentElement.style.colorScheme = window.claimspanApi.initialTheme;

ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);
