/* Feedback form: header button → dialog → validated form → Supabase insert.
   Kept separate from app.js so the contract upload and chat flow are untouched. */
(function () {
  /* ---------- Submit handler: insert into the `feedback` table ----------
     Receives { rating, comment, name, email }; resolves on success or throws
     an Error whose message is safe to show to the user. */
  async function submitFeedback(payload) {
    const db = window.SupabaseDB;
    if (!db || !db.configured) {
      throw new Error("Feedback isn't available right now. Please try again later.");
    }
    try {
      await db.insertFeedback({
        rating: payload.rating,
        feedback: payload.comment,
        name: payload.name,
        email: payload.email,
      });
    } catch (err) {
      console.warn("[feedback] insert failed", err);
      if (err.kind === "network" || err.kind === "timeout") {
        throw new Error("We couldn't reach the server. Check your connection and try again.");
      }
      if (err.status === 400) {
        throw new Error("Some of your answers weren't accepted. Please check them and try again.");
      }
      throw new Error("Something went wrong while sending your feedback. Please try again.");
    }
  }

  /* ---------- Elements ---------- */

  const openBtn = document.getElementById("feedback-btn");
  const dialog = document.getElementById("feedback-dialog");
  const form = document.getElementById("feedback-form");
  const fields = document.getElementById("feedback-fields");
  const successView = document.getElementById("feedback-success");
  const successTitle = document.getElementById("feedback-success-title");
  const againBtn = document.getElementById("feedback-again");
  const formIntro = document.getElementById("feedback-desc");

  const errorBanner = document.getElementById("feedback-error");
  const errorText = document.getElementById("feedback-error-text");

  const ratingInputs = form.querySelectorAll('input[name="rating"]');
  const ratingOptions = form.querySelector(".rating-options");
  const ratingValue = document.getElementById("rating-value");
  const ratingError = document.getElementById("rating-error");

  const comment = document.getElementById("feedback-comment");
  const commentError = document.getElementById("comment-error");
  const commentCount = document.getElementById("comment-count");

  const nameInput = document.getElementById("feedback-name");
  const email = document.getElementById("feedback-email");
  const emailError = document.getElementById("email-error");

  const submitBtn = document.getElementById("feedback-submit");
  const submitLabel = document.getElementById("feedback-submit-label");
  const spinner = submitBtn.querySelector(".spinner");
  const closeBtns = dialog.querySelectorAll("[data-feedback-close]");

  const RATING_WORDS = { 1: "Very poor", 2: "Poor", 3: "Okay", 4: "Good", 5: "Excellent" };
  const RATING_HINT = ratingValue.textContent;
  // Limits mirror the database CHECK constraints on public.feedback.
  const COMMENT_MAX = Number(comment.maxLength); // 2000
  const NAME_MAX = 100;
  const EMAIL_MAX = 254;
  const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  let submitting = false;
  let attempted = false; // show errors live only after the first submit attempt
  let opener = null;

  /* ---------- Open / close ---------- */

  function open() {
    if (dialog.open) return;
    opener = document.activeElement;
    if (!successView.hidden) resetForm(); // start fresh after a successful send
    dialog.showModal();
    const checked = form.querySelector('input[name="rating"]:checked');
    (checked || ratingInputs[0]).focus();
  }

  function close() {
    if (submitting || !dialog.open) return;
    dialog.close();
  }

  // Return focus to whatever opened the dialog.
  dialog.addEventListener("close", () => {
    if (opener && typeof opener.focus === "function") opener.focus();
  });

  // Esc: blocked while a submission is in flight.
  dialog.addEventListener("cancel", (e) => {
    if (submitting) e.preventDefault();
  });

  // Clicking the dimmed backdrop closes (the dialog element itself has no padding,
  // so a click whose target is the dialog can only be on the backdrop).
  dialog.addEventListener("click", (e) => {
    if (e.target === dialog) close();
  });

  openBtn.addEventListener("click", open);
  closeBtns.forEach((b) => b.addEventListener("click", close));
  againBtn.addEventListener("click", () => {
    resetForm();
    ratingInputs[0].focus();
  });

  /* ---------- Validation ---------- */

  function selectedRating() {
    const checked = form.querySelector('input[name="rating"]:checked');
    return checked ? Number(checked.value) : null;
  }

  function setFieldError(errorEl, message, targets) {
    errorEl.textContent = message || "";
    errorEl.hidden = !message;
    targets.forEach((t) => t.setAttribute("aria-invalid", message ? "true" : "false"));
  }

  function validate() {
    const errors = [];

    const rating = selectedRating();
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
      setFieldError(ratingError, "Please choose a rating from 1 to 5.", ratingInputs);
      ratingOptions.dataset.invalid = "true";
      errors.push(ratingInputs[0]);
    } else {
      setFieldError(ratingError, "", ratingInputs);
      ratingOptions.dataset.invalid = "false";
    }

    const commentValue = comment.value.trim();
    if (!commentValue) {
      setFieldError(commentError, "Please enter your feedback.", [comment]);
      errors.push(comment);
    } else if (commentValue.length > COMMENT_MAX) {
      setFieldError(commentError, "Please keep your feedback under " + COMMENT_MAX + " characters.", [comment]);
      errors.push(comment);
    } else {
      setFieldError(commentError, "", [comment]);
    }

    if (nameInput.value.trim().length > NAME_MAX) {
      // maxlength prevents this when typing; guards pasted or scripted input.
      nameInput.value = nameInput.value.trim().slice(0, NAME_MAX);
    }

    const emailValue = email.value.trim();
    if (emailValue && (emailValue.length > EMAIL_MAX || !EMAIL_PATTERN.test(emailValue))) {
      setFieldError(emailError, "Enter a valid email address, like name@example.com.", [email]);
      errors.push(email);
    } else {
      setFieldError(emailError, "", [email]);
    }

    return errors;
  }

  /* ---------- Field behaviour ---------- */

  function updateRatingHint() {
    const r = selectedRating();
    ratingValue.textContent = r ? r + " · " + RATING_WORDS[r] : RATING_HINT;
  }

  function updateCount() {
    commentCount.textContent = comment.value.length + " / " + COMMENT_MAX;
  }

  ratingInputs.forEach((input) =>
    input.addEventListener("change", () => {
      updateRatingHint();
      if (attempted) validate();
    })
  );
  comment.addEventListener("input", () => {
    updateCount();
    if (attempted) validate();
  });
  email.addEventListener("input", () => {
    if (attempted) validate();
  });

  /* ---------- Submit ---------- */

  function setSubmitting(on) {
    submitting = on;
    fields.disabled = on;
    submitBtn.disabled = on;
    submitBtn.setAttribute("aria-busy", on ? "true" : "false");
    spinner.hidden = !on;
    submitLabel.textContent = on ? "Sending…" : "Submit feedback";
    closeBtns.forEach((b) => (b.disabled = on));
  }

  function showError(message) {
    errorText.textContent = message;
    errorBanner.hidden = false;
    errorBanner.focus();
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (submitting) return; // no duplicate submissions

    attempted = true;
    errorBanner.hidden = true;
    const errors = validate();
    if (errors.length) {
      errors[0].focus();
      return;
    }

    const payload = {
      rating: selectedRating(),
      comment: comment.value.trim(),
      name: nameInput.value.trim() || null,
      email: email.value.trim() || null,
    };

    setSubmitting(true);
    try {
      await submitFeedback(payload);
      setSubmitting(false);
      form.hidden = true;
      formIntro.hidden = true;
      successView.hidden = false;
      // Name the dialog after the success view, not the (now hidden) form.
      dialog.setAttribute("aria-labelledby", "feedback-success-title");
      dialog.removeAttribute("aria-describedby");
      successTitle.focus();
    } catch (err) {
      setSubmitting(false);
      showError(
        (err && err.message) || "Something went wrong while sending your feedback. Please try again."
      );
    }
  });

  /* ---------- Reset ---------- */

  function resetForm() {
    form.reset();
    attempted = false;
    errorBanner.hidden = true;
    setFieldError(ratingError, "", ratingInputs);
    ratingOptions.dataset.invalid = "false";
    setFieldError(commentError, "", [comment]);
    setFieldError(emailError, "", [email]);
    updateRatingHint();
    updateCount();
    successView.hidden = true;
    formIntro.hidden = false;
    form.hidden = false;
    dialog.setAttribute("aria-labelledby", "feedback-title");
    dialog.setAttribute("aria-describedby", "feedback-desc");
  }
})();
