package fleet

import (
	"strings"
	"time"
)

type firmwarePollTarget struct {
	host        string
	jobID       string
	target      string
	taskMonitor string
}

func (s *Service) firmwarePollLoop() {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for range ticker.C {
		s.pollFirmwareJobs()
	}
}

func (s *Service) pollFirmwareJobs() {
	s.mu.Lock()
	targets := make([]firmwarePollTarget, 0)
	for host, jobs := range s.data.FirmwareJobs {
		for jobID, job := range jobs {
			if job.Status != "IN_PROGRESS" || job.Mode != "redfish" || job.TaskMonitor == "" {
				continue
			}
			targets = append(targets, firmwarePollTarget{host: host, jobID: jobID, target: job.Target, taskMonitor: job.TaskMonitor})
		}
	}
	s.mu.Unlock()

	completed := make([]firmwarePollTarget, 0)
	for _, target := range targets {
		status, err := s.engine.PollFirmwareUpgrade(target.host, target.taskMonitor)
		s.mu.Lock()
		job := s.data.FirmwareJobs[target.host][target.jobID]
		if job == nil {
			s.mu.Unlock()
			continue
		}
		if err != nil {
			job.LastError = err.Error()
			job.UpdatedAt = now()
			s.persistLocked()
			s.mu.Unlock()
			continue
		}
		state, _ := status["state"].(string)
		switch strings.ToUpper(state) {
		case "COMPLETED":
			job.Status = "COMPLETED"
			job.Progress = 100
			job.Message = "Redfish task completed; host re-inventory scheduled."
			if message, _ := status["message"].(string); message != "" {
				job.Message = message
			}
			completed = append(completed, target)
		case "FAILED", "EXCEPTION", "CANCELLED", "KILLED":
			job.Status = "FAILED"
			job.Message = "Redfish task ended in state " + state + "."
			if message, _ := status["message"].(string); message != "" {
				job.Message = message
			}
		default:
			if percent, ok := status["percent"].(int); ok && percent > job.Progress {
				job.Progress = percent
			}
			if job.Progress < 5 {
				job.Progress = 5
			}
			if message, _ := status["message"].(string); message != "" {
				job.Message = message
			}
		}
		job.LastError = ""
		job.UpdatedAt = now()
		s.persistLocked()
		s.mu.Unlock()
	}
	for _, target := range completed {
		_, _ = s.engine.SetFirmwareVersion(target.host, target.target)
	}
}
