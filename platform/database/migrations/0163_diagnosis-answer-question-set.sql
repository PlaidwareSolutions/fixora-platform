-- 0163_diagnosis-answer-question-set.sql (G-HO-004-1)
-- owner: diagnosis-ai
--
-- Which question set an intake answer was given under, so that a reviewer can tell what the household
-- was asked (plan docs/implementation/G-HO-004-1-plan.md). Expand only: two nullable columns, no
-- default and no change of a stored row. An answer recorded before this file, or by an application of
-- the release before it, has neither: that means "not recorded", never "the current set". Only SQL
-- valid on PostgreSQL 16 and 18.

ALTER TABLE diagnosis.intake_answers
  ADD COLUMN question_set_id text CONSTRAINT intake_answers_question_set_id_check
    CHECK (length(question_set_id) BETWEEN 1 AND 100),
  ADD COLUMN question_set_version integer CONSTRAINT intake_answers_question_set_version_check
    CHECK (question_set_version >= 0),
  ADD CONSTRAINT intake_answers_question_set_shape_check
    CHECK ((question_set_id IS NULL) = (question_set_version IS NULL));

COMMENT ON COLUMN diagnosis.intake_answers.question_set_id IS 'INTERNAL: the governed question set the answer was given under; null when not recorded';
COMMENT ON COLUMN diagnosis.intake_answers.question_set_version IS 'INTERNAL: its version; null when not recorded';
