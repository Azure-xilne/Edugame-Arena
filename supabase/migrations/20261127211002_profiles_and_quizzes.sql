-- ============================================================================
-- Sprint 3B.2A — Migration 02: Identity Profiles & Quiz Management
-- Tables: profiles, quizzes, quiz_questions, question_options
-- ============================================================================

-- 1. profiles (1:1 with auth.users)
CREATE TABLE public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  is_anonymous boolean NOT NULL DEFAULT true,
  last_role_hint public.user_role_hint NOT NULL DEFAULT 'guest_player',
  display_name text NOT NULL DEFAULT 'Guest',
  avatar_emoji text DEFAULT '🎓',
  legacy_guest_teacher_id text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT profiles_display_name_len_chk
    CHECK (char_length(btrim(display_name)) BETWEEN 2 AND 32),
  CONSTRAINT profiles_avatar_emoji_len_chk
    CHECK (avatar_emoji IS NULL OR char_length(avatar_emoji) <= 8)
);

CREATE TRIGGER trg_profiles_set_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_set_updated_at();

-- 2. quizzes
CREATE TABLE public.quizzes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_auth_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  legacy_local_id text,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  subject text NOT NULL,
  grade_level public.grade_level NOT NULL,
  game_mode public.game_mode NOT NULL DEFAULT 'quick-quiz',
  default_competition_mode public.competition_mode NOT NULL DEFAULT 'individual',
  status public.quiz_status NOT NULL DEFAULT 'draft',
  mode_config jsonb NOT NULL DEFAULT '{}'::jsonb,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT quizzes_owner_or_deleted_chk
    CHECK (owner_auth_id IS NOT NULL OR deleted_at IS NOT NULL),
  CONSTRAINT quizzes_title_len_chk
    CHECK (char_length(btrim(title)) BETWEEN 3 AND 120),
  CONSTRAINT quizzes_description_len_chk
    CHECK (char_length(description) <= 500),
  CONSTRAINT quizzes_subject_len_chk
    CHECK (char_length(btrim(subject)) BETWEEN 2 AND 60)
);

CREATE INDEX quizzes_owner_auth_id_idx
  ON public.quizzes (owner_auth_id);

CREATE INDEX quizzes_active_owner_updated_idx
  ON public.quizzes (owner_auth_id, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE UNIQUE INDEX quizzes_owner_legacy_local_uidx
  ON public.quizzes (owner_auth_id, legacy_local_id)
  WHERE legacy_local_id IS NOT NULL AND owner_auth_id IS NOT NULL;

CREATE TRIGGER trg_quizzes_set_updated_at
  BEFORE UPDATE ON public.quizzes
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_set_updated_at();

-- 3. quiz_questions
CREATE TABLE public.quiz_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quiz_id uuid NOT NULL REFERENCES public.quizzes(id) ON DELETE CASCADE,
  order_index integer NOT NULL,
  question_type public.question_type NOT NULL DEFAULT 'multiple_choice',
  prompt text NOT NULL,
  correct_answer jsonb NOT NULL,
  explanation text,
  points integer NOT NULL DEFAULT 1000,
  time_limit_seconds integer NOT NULL DEFAULT 20,
  media_url text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT quiz_questions_order_nonneg_chk
    CHECK (order_index >= 0),
  CONSTRAINT quiz_questions_quiz_order_uk
    UNIQUE (quiz_id, order_index) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT quiz_questions_prompt_len_chk
    CHECK (char_length(btrim(prompt)) BETWEEN 3 AND 300),
  CONSTRAINT quiz_questions_explanation_len_chk
    CHECK (explanation IS NULL OR char_length(explanation) <= 400),
  CONSTRAINT quiz_questions_points_range_chk
    CHECK (points BETWEEN 100 AND 5000),
  CONSTRAINT quiz_questions_time_limit_range_chk
    CHECK (time_limit_seconds BETWEEN 5 AND 120),
  CONSTRAINT quiz_questions_media_url_http_chk
    CHECK (media_url IS NULL OR media_url ~ '^https?://')
);

CREATE INDEX quiz_questions_quiz_id_idx
  ON public.quiz_questions (quiz_id);

CREATE TRIGGER trg_quiz_questions_set_updated_at
  BEFORE UPDATE ON public.quiz_questions
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_set_updated_at();

-- 4. question_options
CREATE TABLE public.question_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  question_id uuid NOT NULL REFERENCES public.quiz_questions(id) ON DELETE CASCADE,
  order_index integer NOT NULL,
  label text NOT NULL,
  is_correct boolean NOT NULL DEFAULT false,
  option_metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT question_options_order_nonneg_chk
    CHECK (order_index >= 0),
  CONSTRAINT question_options_question_order_uk
    UNIQUE (question_id, order_index) DEFERRABLE INITIALLY DEFERRED,
  CONSTRAINT question_options_label_len_chk
    CHECK (char_length(btrim(label)) BETWEEN 1 AND 160)
);

CREATE INDEX question_options_question_id_idx
  ON public.question_options (question_id);

CREATE TRIGGER trg_question_options_set_updated_at
  BEFORE UPDATE ON public.question_options
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_set_updated_at();
