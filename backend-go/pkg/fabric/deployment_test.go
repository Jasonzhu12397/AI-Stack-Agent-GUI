package fabric

import "testing"

func TestBuildDeploymentTasksCoversEverySwitchAndCalico(t *testing.T) {
	req := request()
	result, err := Plan(req)
	if err != nil {
		t.Fatalf("plan: %v", err)
	}
	tasks := BuildDeploymentTasks(&req, result)
	if len(tasks) != len(result.SwitchConfigs)*2+2 {
		t.Fatalf("expected %d tasks, got %d", len(result.SwitchConfigs)*2+2, len(tasks))
	}
	if tasks[0].Kind != TaskSwitchApply || tasks[0].Status != "PENDING_APPROVAL" {
		t.Fatalf("first task must be pending switch apply, got %+v", tasks[0])
	}
	last := tasks[len(tasks)-1]
	if last.Kind != TaskCalicoVerify || last.Target != "kubernetes-control-plane" {
		t.Fatalf("last task must verify Calico, got %+v", last)
	}
	for _, task := range tasks {
		if task.Action == "" || task.Payload == nil {
			t.Fatalf("task %s missing action or payload", task.ID)
		}
	}
}

func TestValidateTaskTransitionRejectsUnapprovedSuccess(t *testing.T) {
	if err := ValidateTaskTransition("PENDING_APPROVAL", "SUCCEEDED"); err == nil {
		t.Fatal("expected pending -> succeeded to be rejected")
	}
	if err := ValidateTaskTransition("APPROVED", "SUCCEEDED"); err == nil {
		t.Fatal("expected approved -> succeeded to be rejected")
	}
	if err := ValidateTaskTransition("RUNNING", "SUCCEEDED"); err != nil {
		t.Fatalf("expected running -> succeeded, got %v", err)
	}
	if err := ValidateTaskTransition("FAILED", "ROLLING_BACK"); err != nil {
		t.Fatalf("expected failed -> rolling back, got %v", err)
	}
	if err := ValidateTaskTransition("NOPE", "SUCCEEDED"); err == nil {
		t.Fatal("expected unknown state to be rejected")
	}
}

func TestAggregateStatusNeverClaimsPrematureSuccess(t *testing.T) {
	tasks := []DeploymentTask{{Status: "SUCCEEDED"}, {Status: "PENDING_APPROVAL"}}
	if got := AggregateStatus(tasks); got == "SUCCEEDED" {
		t.Fatalf("mixed state must not be SUCCEEDED")
	}
	tasks = []DeploymentTask{{Status: "SUCCEEDED"}, {Status: "RUNNING"}}
	if got := AggregateStatus(tasks); got != "RUNNING" {
		t.Fatalf("expected RUNNING, got %s", got)
	}
	tasks = []DeploymentTask{{Status: "SUCCEEDED"}, {Status: "FAILED"}}
	if got := AggregateStatus(tasks); got != "FAILED" {
		t.Fatalf("expected FAILED, got %s", got)
	}
	tasks = []DeploymentTask{{Status: "SUCCEEDED"}, {Status: "SUCCEEDED"}}
	if got := AggregateStatus(tasks); got != "SUCCEEDED" {
		t.Fatalf("expected SUCCEEDED, got %s", got)
	}
}

func TestNextTaskPrefersApprovedApply(t *testing.T) {
	tasks := []DeploymentTask{
		{ID: "task-01", Kind: TaskSwitchVerify, Status: "APPROVED"},
		{ID: "task-02", Kind: TaskSwitchApply, Status: "APPROVED"},
		{ID: "task-03", Kind: TaskCalicoApply, Status: "PENDING_APPROVAL"},
	}
	task, ok := NextTask(tasks)
	if !ok || task.ID != "task-02" {
		t.Fatalf("expected task-02 first, got %+v ok=%v", task, ok)
	}
}
