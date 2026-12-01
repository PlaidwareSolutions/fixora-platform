-- 0114_engagement-review-answers.sql (FIX-HO-014 Part 4)
-- owner: engagement
--
-- The answers of the private feedback form (FIX-HO-014 plan section 12, P4-2). Founder round 34,
-- item 5 (OD-ENG-001-01): five questions, fixed choice only, every answer optional, no star score,
-- no free text, nothing published or shown to the technician; OD-ENG-003-02 option C: no
-- moderation, SUBMITTED stays terminal. Expand only, plus the one CHECK the 0059 comment says this
-- migration drops. No row is touched (no review can be SUBMITTED before it). Only SQL valid on
-- PostgreSQL 16 and 18.
--
-- 1. Five nullable answer columns, one per question, each held to its closed codes by a named CHECK.
--    NULL is "not answered". The question wording lives with the form; the codes are its identifiers:
--    arrived_in_window  "Did the technician arrive in the scheduled window?"  YES, NO
--    work_explained     "Was the work explained clearly before it started?"   YES, PARTLY, NO
--    problem_fixed      "Is the problem fixed?"                  YES, PARTLY, NO, TOO_EARLY_TO_TELL
--    area_left_clean    "Was the work area left clean?"                        YES, NO
--    would_book_again   "Would you book us again?"                             YES, MAYBE, NO
-- 2. reviews_answers_check: an answer only on a SUBMITTED review.
-- 3. reviews_answers_guard: answers are written once, with the submission, and never changed.
-- 4. reviews_submission_undecided_check is dropped: a review can now be SUBMITTED.

ALTER TABLE engagement.reviews
  ADD COLUMN answer_arrived_in_window text
    CONSTRAINT reviews_answer_arrived_in_window_check
    CHECK (answer_arrived_in_window IN ('YES', 'NO')),
  ADD COLUMN answer_work_explained text
    CONSTRAINT reviews_answer_work_explained_check
    CHECK (answer_work_explained IN ('YES', 'PARTLY', 'NO')),
  ADD COLUMN answer_problem_fixed text
    CONSTRAINT reviews_answer_problem_fixed_check
    CHECK (answer_problem_fixed IN ('YES', 'PARTLY', 'NO', 'TOO_EARLY_TO_TELL')),
  ADD COLUMN answer_area_left_clean text
    CONSTRAINT reviews_answer_area_left_clean_check
    CHECK (answer_area_left_clean IN ('YES', 'NO')),
  ADD COLUMN answer_would_book_again text
    CONSTRAINT reviews_answer_would_book_again_check
    CHECK (answer_would_book_again IN ('YES', 'MAYBE', 'NO'));

ALTER TABLE engagement.reviews
  ADD CONSTRAINT reviews_answers_check
    CHECK (state = 'SUBMITTED' OR (answer_arrived_in_window IS NULL
      AND answer_work_explained IS NULL AND answer_problem_fixed IS NULL
      AND answer_area_left_clean IS NULL AND answer_would_book_again IS NULL));

-- the answers are written with the submission, once
CREATE FUNCTION engagement.reviews_answers_guard() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.submitted_at IS NOT NULL AND (
    NEW.answer_arrived_in_window IS DISTINCT FROM OLD.answer_arrived_in_window
    OR NEW.answer_work_explained IS DISTINCT FROM OLD.answer_work_explained
    OR NEW.answer_problem_fixed IS DISTINCT FROM OLD.answer_problem_fixed
    OR NEW.answer_area_left_clean IS DISTINCT FROM OLD.answer_area_left_clean
    OR NEW.answer_would_book_again IS DISTINCT FROM OLD.answer_would_book_again) THEN
    RAISE EXCEPTION 'engagement.reviews answers are written once'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'reviews_answers_fixed';
  END IF;
  RETURN NEW;
END;
$$;

-- named to fire after reviews_guard_update (triggers fire in name order), so a moved submission is
-- still reported as reviews_submitted_fixed
CREATE TRIGGER reviews_submitted_answers_guard_update
  BEFORE UPDATE ON engagement.reviews
  FOR EACH ROW EXECUTE FUNCTION engagement.reviews_answers_guard();

ALTER TABLE engagement.reviews DROP CONSTRAINT reviews_submission_undecided_check;

COMMENT ON TABLE engagement.reviews IS 'CONFIDENTIAL: a request for private feedback to Fixora about one job and its submission (OD-W7-06: never published, no score; OD-ENG-001-01, founder round 34: five optional fixed-choice answers).';
COMMENT ON COLUMN engagement.reviews.answer_arrived_in_window IS 'CONFIDENTIAL: the requested person''s answer (YES, NO) or NULL; written once with the submission; never logged.';
COMMENT ON COLUMN engagement.reviews.answer_work_explained IS 'CONFIDENTIAL: the requested person''s answer (YES, PARTLY, NO) or NULL; written once with the submission; never logged.';
COMMENT ON COLUMN engagement.reviews.answer_problem_fixed IS 'CONFIDENTIAL: the requested person''s answer (YES, PARTLY, NO, TOO_EARLY_TO_TELL) or NULL; written once with the submission; never logged.';
COMMENT ON COLUMN engagement.reviews.answer_area_left_clean IS 'CONFIDENTIAL: the requested person''s answer (YES, NO) or NULL; written once with the submission; never logged.';
COMMENT ON COLUMN engagement.reviews.answer_would_book_again IS 'CONFIDENTIAL: the requested person''s answer (YES, MAYBE, NO) or NULL; written once with the submission; never logged.';
COMMENT ON FUNCTION engagement.reviews_answers_guard() IS 'FIX-HO-014 P4-2: the answers are written once, with the submission (reviews_answers_fixed).';
