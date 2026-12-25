import React from 'react';
import ReactDOM from 'react-dom/client';
import { App as AntApp, ConfigProvider } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { appTokens } from '../shared/appearance';
import Application from './app/App';
import './app/styles.css';
import DesktopShell from './desktop/DesktopShell';
ReactDOM.createRoot(document.getElementById('root')!).render(<React.StrictMode><ConfigProvider locale={zhCN} theme={{token:appTokens,components:{Layout:{siderBg:'#0c2925',headerBg:'#ffffff'},Menu:{darkItemBg:'#0c2925',darkItemSelectedBg:'#175548'}}}}><AntApp><DesktopShell><Application/></DesktopShell></AntApp></ConfigProvider></React.StrictMode>);
