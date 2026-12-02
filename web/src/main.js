import { createApp } from 'vue';
import './styles/app.css';
import MobileChrome from './components/MobileChrome.vue';
import AuthFooter from './components/AuthFooter.vue';
import DiagnosticsInspector from './components/DiagnosticsInspector.vue';
import { initDashboardRuntime } from './legacy-runtime.js';

const mobileMount = document.getElementById('vue-mobile-chrome');
if (mobileMount) createApp(MobileChrome).mount(mobileMount);

const authMount = document.getElementById('vue-auth-footer');
if (authMount) createApp(AuthFooter).mount(authMount);

const diagMount = document.getElementById('vue-diag-inspector');
if (diagMount) createApp(DiagnosticsInspector).mount(diagMount);

initDashboardRuntime();
