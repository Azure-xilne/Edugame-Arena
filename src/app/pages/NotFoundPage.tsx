import { Link } from 'react-router-dom';
import { Card, getButtonClasses } from '../../components/ui';

export function NotFoundPage() {
  return (
    <Card accent="coral" className="mx-auto max-w-lg text-center space-y-4">
      <p className="font-display text-4xl font-bold text-[#e11d48]">404</p>
      <h1 className="text-2xl font-bold text-[#1e1b4b]">Arena Route Not Found</h1>
      <p className="text-sm text-[#4b5563]">
        That classroom route does not exist. Head back to the EduGame Arena home screen.
      </p>
      <div>
        <Link to="/" className={getButtonClasses('purple', 'md')}>
          Go Home
        </Link>
      </div>
    </Card>
  );
}
