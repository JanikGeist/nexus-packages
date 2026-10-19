-- CreateTable
CREATE TABLE `notes` (
    `id` VARCHAR(191) NOT NULL,
    `owner_user_id` VARCHAR(191) NOT NULL,
    `title` VARCHAR(255) NOT NULL,

    INDEX `notes_owner_user_id_idx`(`owner_user_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Needs CREATE VIEW, which no service user has in production.
CREATE VIEW `note_titles` AS SELECT `id`, `title` FROM `notes`;
