-- Made-up example. Admin commands typed in chat, the old way.
local Players = game:GetService("Players")
local ADMINS = { [1] = true }

local function run(player, message)
	if not ADMINS[player.UserId] then return end
	local words = string.split(message, " ")
	if words[1] == ";kick" then
		local target = Players:FindFirstChild(words[2] or "")
		if target then target:Kick("Removed by an admin") end
	elseif words[1] == ";bring" then
		local target = Players:FindFirstChild(words[2] or "")
		if target and target.Character and player.Character then
			target.Character:PivotTo(player.Character:GetPivot())
		end
	elseif words[1] == "/speed" then
		player.Character.Humanoid.WalkSpeed = math.clamp(tonumber(words[2]) or 16, 0, 60)
	end
end

Players.PlayerAdded:Connect(function(player)
	player.Chatted:Connect(function(message)
		run(player, message)
	end)
end)
