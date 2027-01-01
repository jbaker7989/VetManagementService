-- min-app-version: 1.0.0
CREATE TABLE photo_blobs (
    clinic_id text NOT NULL,
    sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    bytes bytea NOT NULL,
    size integer NOT NULL CHECK (size BETWEEN 1 AND 4194304 AND size = octet_length(bytes)),
    mime_type text NOT NULL CHECK (mime_type = 'image/webp'),
    width integer NOT NULL CHECK (width BETWEEN 1 AND 2560),
    height integer NOT NULL CHECK (height BETWEEN 1 AND 2560),
    PRIMARY KEY (clinic_id, sha256)
);

CREATE TABLE photo_attachments (
    clinic_id text NOT NULL,
    id text NOT NULL,
    patient_id text NOT NULL,
    visit_id text,
    main_hash text NOT NULL,
    thumbnail_hash text NOT NULL,
    added_by text NOT NULL,
    added_at text NOT NULL,
    added_event_id text NOT NULL UNIQUE REFERENCES audit_events (event_id),
    PRIMARY KEY (clinic_id, id),
    FOREIGN KEY (clinic_id, main_hash) REFERENCES photo_blobs (clinic_id, sha256),
    FOREIGN KEY (clinic_id, thumbnail_hash) REFERENCES photo_blobs (clinic_id, sha256)
);

CREATE INDEX photo_attachments_patient ON photo_attachments (clinic_id, patient_id);
CREATE INDEX photo_attachments_visit ON photo_attachments (clinic_id, visit_id);

CREATE TABLE active_photo_attachments (
    clinic_id text NOT NULL,
    id text NOT NULL,
    PRIMARY KEY (clinic_id, id),
    FOREIGN KEY (clinic_id, id) REFERENCES photo_attachments (clinic_id, id)
);
