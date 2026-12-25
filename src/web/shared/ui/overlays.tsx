import { useCallback, type ReactNode } from 'react';
import { App, Drawer, Modal, type DrawerProps, type ModalFuncProps, type ModalProps } from 'antd';
import { MovableDialog } from './MovableDialog';
import './overlays.css';

const dialogLayout = {
  wrapClassName: 'app-dialog-wrap',
  modalRender: (node: ReactNode) => <MovableDialog>{node}</MovableDialog>,
};

export function AppModal(props: ModalProps) {
  return <Modal {...props} {...dialogLayout} />;
}

export function useAppConfirm() {
  const { modal } = App.useApp();
  return useCallback((options: ModalFuncProps) => modal.confirm({ ...options, ...dialogLayout }), [modal]);
}

export function SideDrawer({ rootClassName, ...props }: DrawerProps) {
  return <Drawer {...props} rootClassName={['app-side-drawer', rootClassName].filter(Boolean).join(' ')} />;
}
