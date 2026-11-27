import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AppShell } from './layout/AppShell';
import { GameSessionPage } from './pages/GameSessionPage';
import { HomePage } from './pages/HomePage';
import { JoinRoomPage } from './pages/JoinRoomPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { ResultsPage } from './pages/ResultsPage';
import { RoomLobbyPage } from './pages/RoomLobbyPage';
import { TeacherCreatePage } from './pages/TeacherCreatePage';
import { TeacherDashboardPage } from './pages/TeacherDashboardPage';
import { TeacherQuizzesPage } from './pages/TeacherQuizzesPage';

export function AppRouter() {
  return (
    <BrowserRouter>
      <AppShell>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/teacher" element={<TeacherDashboardPage />} />
          <Route path="/teacher/quizzes" element={<TeacherQuizzesPage />} />
          <Route path="/teacher/create" element={<TeacherCreatePage />} />
          <Route path="/join" element={<JoinRoomPage />} />
          <Route path="/room/:roomCode" element={<RoomLobbyPage />} />
          <Route path="/game/:sessionId" element={<GameSessionPage />} />
          <Route path="/results/:sessionId" element={<ResultsPage />} />
          <Route path="*" element={<NotFoundPage />} />
        </Routes>
      </AppShell>
    </BrowserRouter>
  );
}
