import type { ButtonHTMLAttributes, ReactNode } from 'react';
import Button, { type ButtonVariant } from './ui/Button';

type ActionButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  children: ReactNode;
  variant?: ButtonVariant;
};

/** Kept for existing call sites; new code uses ui/Button directly. */
export default function ActionButton({ children, variant = 'primary', ...props }: ActionButtonProps) {
  return <Button variant={variant} {...props}>{children}</Button>;
}
