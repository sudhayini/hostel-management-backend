const express = require("express");
const Notification = require("../models/notification");
const authMiddleware = require("../middleware/authmiddleware");
const { sendSMS } = require("../services/smsService");
const Resident = require("../models/Resident");
const User = require("../models/user");

const router = express.Router();

const allowedTypes = [
  "Overdue",
  "Due Soon",
  "Maintenance",
  "General",
];

// Create an in-app notification for the logged-in user.
router.post("/", authMiddleware, async (req, res) => {
  try {
    const { message, type = "General" } = req.body;

    if (typeof message !== "string" || !message.trim()) {
      return res.status(400).json({
        message: "Notification message is required",
      });
    }

    if (!allowedTypes.includes(type)) {
      return res.status(400).json({
        message: "Invalid notification type",
      });
    }

    const notification = await Notification.create({
      userId: req.user.id,
      message: message.trim(),
      type,
    });

    return res.status(201).json(notification);
  } catch (error) {
    console.error("Create notification error:", error.message);

    return res.status(500).json({
      message: "Failed to create notification",
    });
  }
});

// Fetch notifications.
router.get("/", authMiddleware, async (req, res) => {
  try {
    const isStaffOrAdmin = ["admin", "staff"].includes(
      req.user.role
    );

    const notifications = await Notification.find(
      isStaffOrAdmin ? {} : { userId: req.user.id }
    ).sort({ createdAt: -1 });

    return res.json(notifications);
  } catch (error) {
    console.error("Fetch notification error:", error.message);

    return res.status(500).json({
      message: "Failed to fetch notifications",
    });
  }
});

// Send an in-app notification to one resident or all residents.
router.post("/send-in-app", authMiddleware, async (req, res) => {
  try {
    if (!["admin", "staff"].includes(req.user.role)) {
      return res.status(403).json({
        message: "Only admin or staff can send notifications",
      });
    }

    const {
      residentId,
      sendToAll = false,
      message,
      type = "General",
    } = req.body;

    if (typeof message !== "string" || !message.trim()) {
      return res.status(400).json({
        message: "Notification message is required",
      });
    }

    if (!allowedTypes.includes(type)) {
      return res.status(400).json({
        message: "Invalid notification type",
      });
    }

    if (typeof sendToAll !== "boolean") {
      return res.status(400).json({
        message: "sendToAll must be true or false",
      });
    }

    if (!sendToAll && !residentId) {
      return res.status(400).json({
        message: "Please select a resident",
      });
    }

    const residents = sendToAll
      ? await Resident.find({})
      : [await Resident.findById(residentId)].filter(Boolean);

    if (residents.length === 0) {
      return res.status(404).json({
        message: "No residents found",
      });
    }

    const users = await User.find({
      role: "resident",
    });

    const userMap = new Map(
      users.map((user) => [
        user.email.trim().toLowerCase(),
        user,
      ])
    );

    const notificationDocs = [];
    const results = [];

    for (const resident of residents) {
      const user = userMap.get(
        resident.email.trim().toLowerCase()
      );

      if (!user) {
        results.push({
          resident: resident.name,
          saved: false,
          error: "Resident login account not found",
        });
        continue;
      }

      notificationDocs.push({
        userId: user._id,
        message: message.trim(),
        type,
      });

      results.push({
        resident: resident.name,
        saved: true,
      });
    }

    if (notificationDocs.length > 0) {
      await Notification.insertMany(notificationDocs);
    }

    return res.status(201).json({
      message: `In-app notifications saved for ${notificationDocs.length} resident(s).`,
      summary: {
        totalResidents: residents.length,
        inAppSaved: notificationDocs.length,
      },
      results,
    });
  } catch (error) {
    console.error("Send in-app notification error:", error.message);

    return res.status(500).json({
      message: "Failed to send in-app notification",
    });
  }
});

// Send SMS to one resident or all residents.
router.post("/send-sms", authMiddleware, async (req, res) => {
  try {
    if (!["admin", "staff"].includes(req.user.role)) {
      return res.status(403).json({
        message: "Only admin or staff can send SMS",
      });
    }

    const {
      residentId,
      sendToAll = false,
      message,
      type = "General",
    } = req.body;

    if (typeof message !== "string" || !message.trim()) {
      return res.status(400).json({
        message: "SMS message is required",
      });
    }

    if (!allowedTypes.includes(type)) {
      return res.status(400).json({
        message: "Invalid notification type",
      });
    }

    if (typeof sendToAll !== "boolean") {
      return res.status(400).json({
        message: "sendToAll must be true or false",
      });
    }

    if (!sendToAll && !residentId) {
      return res.status(400).json({
        message: "Select a resident or choose All Residents",
      });
    }

    const residents = sendToAll
      ? await Resident.find({})
      : [await Resident.findById(residentId)].filter(Boolean);

    if (residents.length === 0) {
      return res.status(404).json({
        message: sendToAll
          ? "No residents found"
          : "Resident not found",
      });
    }

    const results = [];

    for (const resident of residents) {
      if (!resident.phone) {
        results.push({
          resident: resident.name,
          inAppSaved: false,
          smsSubmitted: false,
          smsStatus: null,
          smsSid: null,
          smsError: "Resident phone number is missing",
        });
        continue;
      }

      try {
        const smsResult = await sendSMS(
          resident.phone,
          message.trim()
        );

        results.push({
          resident: resident.name,
          inAppSaved: false,
          smsSubmitted: true,
          smsStatus: smsResult.status,
          smsSid: smsResult.sid,
          smsError: null,
        });
      } catch (error) {
        console.error(
          `SMS failed for resident ${resident.name}:`,
          error.message,
          "Twilio code:",
          error.code
        );

        results.push({
          resident: resident.name,
          inAppSaved: false,
          smsSubmitted: false,
          smsStatus: null,
          smsSid: null,
          smsError: error.message,
        });
      }
    }

    const smsSubmitted = results.filter(
      (item) => item.smsSubmitted
    ).length;

    const smsFailed = results.length - smsSubmitted;

    return res.status(201).json({
      message: `SMS submitted for ${smsSubmitted} resident(s). Failed for ${smsFailed} resident(s).`,
      summary: {
        totalResidents: residents.length,
        inAppSaved: 0,
        smsSubmitted,
        smsFailed,
      },
      results,
    });
  } catch (error) {
    console.error("Send resident SMS error:", error.message);

    return res.status(500).json({
      message: "Failed to send resident SMS",
    });
  }
});

// Mark a notification as read.
router.put("/:id/read", authMiddleware, async (req, res) => {
  try {
    const isStaffOrAdmin = ["admin", "staff"].includes(
      req.user.role
    );

    const filter = isStaffOrAdmin
      ? { _id: req.params.id }
      : {
          _id: req.params.id,
          userId: req.user.id,
        };

    const notification = await Notification.findOneAndUpdate(
      filter,
      { isRead: true },
      { new: true }
    );

    if (!notification) {
      return res.status(404).json({
        message: "Notification not found",
      });
    }

    return res.json(notification);
  } catch (error) {
    console.error("Mark notification read error:", error.message);

    return res.status(500).json({
      message: "Failed to mark notification as read",
    });
  }
});

// Delete a notification.
router.delete("/:id", authMiddleware, async (req, res) => {
  try {
    const isStaffOrAdmin = ["admin", "staff"].includes(
      req.user.role
    );

    const filter = isStaffOrAdmin
      ? { _id: req.params.id }
      : {
          _id: req.params.id,
          userId: req.user.id,
        };

    const notification = await Notification.findOneAndDelete(
      filter
    );

    if (!notification) {
      return res.status(404).json({
        message: "Notification not found",
      });
    }

    return res.json({
      message: "Notification deleted successfully",
    });
  } catch (error) {
    console.error("Delete notification error:", error.message);

    return res.status(500).json({
      message: "Failed to delete notification",
    });
  }
});

module.exports = router;
